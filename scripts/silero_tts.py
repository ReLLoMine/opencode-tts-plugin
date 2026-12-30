#!/usr/bin/env python3
"""Silero TTS v4_ru wrapper (CPU, local cache): text or SSML -> wav.

Requires a venv with torch (CPU), numpy, omegaconf; model cache under --cache-dir.
Supports Silero '+' stress marks directly (produced by ruaccent_text.py).
With --ssml passes text via model.apply_tts(ssml_text=...) (Silero v4 supports SSML:
<speak>, <prosody rate/pitch>, <break> etc.); '+' marks are passed unchanged.

Security: the model is downloaded from a pinned URL and verified against a pinned
SHA-256 before loading (torch.package), so no unpinned remote Python code is executed.
"""
from __future__ import annotations
import argparse, hashlib, os, sys, urllib.request, wave
from pathlib import Path

# Pinned Silero TTS checkpoints (URL + SHA-256). Add new entries only with a verified hash.
PINNED_MODELS: dict[str, dict[str, str]] = {
    "v4_ru": {
        "url": "https://models.silero.ai/models/tts/ru/v4_ru.pt",
        "sha256": "896ab96347d5bd781ab97959d4fd6885620e5aab52405d3445626eb7c1414b00",
    },
}
MODEL_URL = PINNED_MODELS["v4_ru"]["url"]
MODEL_SHA256 = PINNED_MODELS["v4_ru"]["sha256"]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 256), b""):
            h.update(chunk)
    return h.hexdigest()


def resolve_model(model: str) -> tuple[str, str]:
    spec = PINNED_MODELS.get(model)
    if not spec:
        known = ", ".join(sorted(PINNED_MODELS))
        raise ValueError(f"unsupported/unpinned silero model '{model}' (pinned: {known})")
    return spec["url"], spec["sha256"]


def ensure_model(url: str, expected_sha256: str, dest: Path) -> Path:
    """Return path to a verified checkpoint, downloading it if missing/corrupt."""
    if dest.exists():
        if sha256_file(dest) == expected_sha256:
            return dest
        dest.unlink()
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    print(f"downloading silero model {url} -> {dest}", file=sys.stderr, flush=True)
    req = urllib.request.Request(url, headers={"User-Agent": "opencode-tts-plugin/silero"})
    h = hashlib.sha256()
    try:
        with urllib.request.urlopen(req, timeout=300) as r, part.open("wb") as f:
            while True:
                chunk = r.read(1024 * 256)
                if not chunk:
                    break
                h.update(chunk)
                f.write(chunk)
        digest = h.hexdigest()
        if digest != expected_sha256:
            raise RuntimeError(f"silero model checksum mismatch: expected {expected_sha256}, got {digest}")
        part.replace(dest)
    finally:
        try:
            if part.exists():
                part.unlink()
        except OSError:
            pass
    return dest


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--text', default=None)
    ap.add_argument('-i', '--input-file', default=None)
    ap.add_argument('-o', '--output', required=True)
    ap.add_argument('-p', '--voice', default='aidar')
    ap.add_argument('-R', '--sample-rate', type=int, default=48000)
    ap.add_argument('--model', default='v4_ru')
    ap.add_argument('--cache-dir', default=None)
    ap.add_argument('--ssml', action='store_true', help='Pass text as SSML via apply_tts(ssml_text=...)')
    args = ap.parse_args()
    text = args.text
    if args.input_file:
        text = Path(args.input_file).read_text(encoding='utf-8')
    if not text or not text.strip():
        print('text is required', file=sys.stderr)
        return 2
    root = Path(__file__).resolve().parent
    cache = Path(args.cache_dir) if args.cache_dir else root / 'cache'
    cache = cache.expanduser().resolve()
    cache.mkdir(parents=True, exist_ok=True)
    # Respect --cache-dir even if TORCH_HOME is already set in the environment.
    os.environ["TORCH_HOME"] = str(cache)
    try:
        url, sha256 = resolve_model(args.model)
    except ValueError as e:
        print(str(e), file=sys.stderr)
        return 2
    model_path = ensure_model(url, sha256, cache / f"{args.model}.pt")
    import torch
    torch.hub.set_dir(str(cache))
    torch.set_num_threads(max(1, min(4, os.cpu_count() or 1)))
    model = torch.package.PackageImporter(str(model_path)).load_pickle("tts_models", "model")
    model.to(torch.device('cpu'))
    if args.ssml:
        audio = model.apply_tts(ssml_text=text.strip(), speaker=args.voice, sample_rate=args.sample_rate)
    else:
        audio = model.apply_tts(text=text.strip(), speaker=args.voice, sample_rate=args.sample_rate)
    arr = (audio.clamp(-1, 1).cpu().numpy() * 32767.0).astype('<i2')
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(out), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(args.sample_rate); w.writeframes(arr.tobytes())
    mode = 'ssml' if args.ssml else 'text'
    print(f'OK: {out} voice={args.voice} sr={args.sample_rate} mode={mode} bytes={out.stat().st_size}')
    return 0

if __name__ == '__main__':
    sys.exit(main())
