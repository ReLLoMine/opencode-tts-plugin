#!/usr/bin/env python3
"""Put Russian stress marks ('+' before stressed vowel) and restore ё via ruaccent.

Input: text on stdin or -i FILE. Output: accented text (utf-8) to stdout.
Cache defaults to $RUACCENT_CACHE or --cache DIR (set to <project>/.tools/tts/ruaccent/cache).
Library stdout noise is redirected to stderr so stdout is only the accented text.
"""
from __future__ import annotations
import argparse, contextlib, os, sys
from pathlib import Path


def _reconfigure_utf8(stream) -> None:
    try:
        stream.reconfigure(encoding="utf-8", newline="\n")
    except Exception:
        pass


def main() -> int:
    _reconfigure_utf8(sys.stdout)
    _reconfigure_utf8(sys.stdin)
    ap = argparse.ArgumentParser()
    ap.add_argument("-i", "--input-file")
    ap.add_argument("--text")
    ap.add_argument("--model", default="small")
    ap.add_argument("--cache")
    args = ap.parse_args()
    if args.input_file:
        text = Path(args.input_file).read_text(encoding="utf-8")
    elif args.text is not None:
        text = args.text
    else:
        text = sys.stdin.read()
    if not text.strip():
        print("text is required", file=sys.stderr)
        return 2
    if args.cache:
        os.environ["RUACCENT_CACHE"] = args.cache
    elif "RUACCENT_CACHE" not in os.environ:
        os.environ["RUACCENT_CACHE"] = str(Path(__file__).resolve().parent.parent / ".tools" / "tts" / "ruaccent" / "cache")
    try:
        from ruaccent import RUAccent
    except Exception as e:
        print(f"ruaccent is not installed: {e}", file=sys.stderr)
        return 3
    with contextlib.redirect_stdout(sys.stderr):
        acc = RUAccent()
        acc.load(model=args.model)
        out = acc.process_all(text.strip())
    sys.stdout.write(str(out).strip() + "\n")
    sys.stdout.flush()
    return 0

if __name__ == "__main__":
    sys.exit(main())
