#!/usr/bin/env python3
"""Silero TTS v4_ru wrapper (CPU, local cache): text -> wav.

Requires a venv with torch (CPU), numpy, omegaconf; model cache under --cache-dir.
Supports Silero '+' stress marks directly (produced by ruaccent_text.py).
"""
from __future__ import annotations
import argparse, os, sys, wave
from pathlib import Path

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--text', default=None)
    ap.add_argument('-i', '--input-file', default=None)
    ap.add_argument('-o', '--output', required=True)
    ap.add_argument('-p', '--voice', default='aidar')
    ap.add_argument('-R', '--sample-rate', type=int, default=48000)
    ap.add_argument('--model', default='v4_ru')
    ap.add_argument('--cache-dir', default=None)
    args = ap.parse_args()
    text = args.text
    if args.input_file:
        text = Path(args.input_file).read_text(encoding='utf-8')
    if not text or not text.strip():
        print('text is required', file=sys.stderr)
        return 2
    root = Path(__file__).resolve().parent
    cache = Path(args.cache_dir) if args.cache_dir else root / 'cache'
    os.environ.setdefault('TORCH_HOME', str(cache))
    import torch
    torch.set_num_threads(max(1, min(4, os.cpu_count() or 1)))
    model, _ = torch.hub.load(repo_or_dir='snakers4/silero-models', model='silero_tts', language='ru', speaker=args.model, trust_repo=True)
    model.to(torch.device('cpu'))
    audio = model.apply_tts(text=text.strip(), speaker=args.voice, sample_rate=args.sample_rate)
    arr = (audio.clamp(-1, 1).cpu().numpy() * 32767.0).astype('<i2')
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(out), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(args.sample_rate); w.writeframes(arr.tobytes())
    print(f'OK: {out} voice={args.voice} sr={args.sample_rate} bytes={out.stat().st_size}')
    return 0

if __name__ == '__main__':
    sys.exit(main())
