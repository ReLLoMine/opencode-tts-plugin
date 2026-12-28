#!/usr/bin/env python3
"""Convert ruaccent accented text ('+' before stressed vowel) into piper [[raw phonemes]] with relocated stress.

Piper's espeak-ng phonemizer treats literal '+' as the word 'плюс', so we phonemize words and move the IPA stress
mark (ˈ) to the vowel selected by ruaccent, then feed [[phonemes]] blocks that piper supports natively.
"""
import re, sys

from piper_tts.phonemize_espeak import EspeakPhonemizer
VOWEL_LETTERS = set('аеёиоуыэюяАЕЁИОУЫЭЮЯ')
VOWEL_PHONES = set('aɐɑæeɛiɪoɔuʊɨəʌɚɜɵøœyʏ')
STRESS = set('ˈˌ')
def phonemize_word(ph, word):
    parts = ph.phonemize('ru', word)
    return ''.join(''.join(p) for p in parts if p)
def find_stress_index(token):
    # token contains letters and +
    vowel_idx = -1
    pending_plus = False
    clean = []
    target = None
    for ch in token:
        if ch == '+':
            pending_plus = True
            continue
        if ch in VOWEL_LETTERS:
            vowel_idx += 1
            if pending_plus and target is None:
                target = vowel_idx
            pending_plus = False
        clean.append(ch)
    return ''.join(clean), target
def fix_stress(phon, target):
    if target is None:
        return phon
    chars = [c for c in phon if c not in STRESS]
    pos = [i for i,c in enumerate(chars) if c in VOWEL_PHONES]
    if target >= len(pos):
        return ''.join(chars)
    # insert stress before vowel; if immediately preceded by palatalization modifier, should stress come after modifier? existing phonemes had ʲ before ˈ; check: v ʲ ˈ e ; vowel at e, insert before e = after ʲ
    idx = pos[target]
    chars.insert(idx, 'ˈ')
    return ''.join(chars)
def convert(text):
    ph = EspeakPhonemizer()
    parts = []
    for tok in re.findall(r'\s+|[А-Яа-яЁё+]+|[^\s]+', text):
        if not tok:
            continue
        if tok.isspace():
            parts.append(' ')
            continue
        if re.fullmatch(r'[А-Яа-яЁё+]+', tok):
            word, target = find_stress_index(tok)
            phon = phonemize_word(ph, word)
            parts.append(fix_stress(phon, target))
        else:
            if all(c in '.,!?;:—…-()«»"\'' for c in tok):
                parts.append(tok)
            else:
                parts.append(phonemize_word(ph, tok))
    s = ''.join(parts)
    s = re.sub(r' {2,}', ' ', s)
    s = re.sub(r'\s+([.,!?;:…])', r'\1', s).strip()
    return '[[' + s + ']]'
if __name__ == '__main__':
    import argparse
    ap = argparse.ArgumentParser(description="Convert ruaccent '+' accented Russian text to piper raw phoneme blocks with corrected stress.")
    ap.add_argument('-i', '--input-file')
    ap.add_argument('--text')
    args = ap.parse_args()
    if args.input_file:
        text = open(args.input_file, encoding='utf-8').read()
    elif args.text is not None:
        text = args.text
    else:
        text = sys.stdin.read()
    sys.stdout.write(convert(text))
