#!/usr/bin/env python3
"""Cross-platform TTS installer for opencode-tts-plugin.

Installs (without root where possible) into <project>/.tools/tts:
  - piper-tts in a local Python venv;
  - Russian piper voices (ru_RU-irina/denis/natasha-medium by default);
  - espeak-ng (local extraction from Debian packages on Linux, MSI administrative
    install on Windows, or an existing binary in PATH);
  - ffmpeg with libopus (existing binary, or local static build fallback);
  - writes tts_paths.json and verifies synthesis -> ogg/opus.

Usage:
  python3 scripts/install_tts.py [--project DIR] [--tools-dir .tools]
      [--voices irina,denis,natasha] [--skip-piper] [--skip-models]
      [--skip-espeak] [--skip-ffmpeg] [--verify-only] [--force]
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import venv
import zipfile
from pathlib import Path

VERSION = "0.1.0"
HF_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main/ru/ru_RU"
DEFAULT_VOICES = ["irina", "denis", "natasha", "dmitri", "ruslan"]
VOICE_URLS = {
    v: f"{HF_BASE}/{v}/medium/ru_RU-{v}-medium" for v in DEFAULT_VOICES
}
ESPEAK_MSI = "https://github.com/espeak-ng/espeak-ng/releases/download/1.52.0/espeak-ng.msi"
FFMPEG_WIN_ZIP = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"
FFMPEG_LINUX_TAR = "https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz"
ESPEAK_DEBS = ["espeak-ng", "libespeak-ng1", "libpcaudio0", "libsonic0", "espeak-ng-data"]


def log(msg: str) -> None:
    print(f"[tts-install] {msg}", flush=True)


def run(cmd: list[str], *, cwd: Path | None = None, env: dict[str, str] | None = None, timeout: int = 600) -> subprocess.CompletedProcess:
    full_env = os.environ.copy()
    if env:
        full_env.update(env)
    return subprocess.run(cmd, cwd=str(cwd) if cwd else None, env=full_env, capture_output=True, text=True, timeout=timeout)


def check_cmd(cmd: list[str], timeout: int = 30) -> bool:
    try:
        r = run(cmd, timeout=timeout)
        return r.returncode == 0
    except Exception:
        return False


def download(url: str, dest: Path, *, min_size: int = 1024, retries: int = 3, quiet: bool = False) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size >= min_size:
        if not quiet:
            log(f"already present: {dest} ({dest.stat().st_size / 1048576:.1f} MB)")
        return
    tmp = dest.with_suffix(dest.suffix + ".part")
    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            if not quiet:
                log(f"download {url} -> {dest} (attempt {attempt}/{retries})")
            req = urllib.request.Request(url, headers={"User-Agent": f"opencode-tts-plugin/{VERSION}"})
            with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
                total = int(r.headers.get("Content-Length") or 0)
                done = 0
                while True:
                    chunk = r.read(1024 * 256)
                    if not chunk:
                        break
                    f.write(chunk)
                    done += len(chunk)
                    if not quiet and total > 0 and done % (8 * 1024 * 1024) < 1024 * 256:
                        print(f"  {done / 1048576:.1f}/{total / 1048576:.1f} MB", flush=True)
            if tmp.stat().st_size < min_size:
                raise RuntimeError(f"downloaded file too small ({tmp.stat().st_size} bytes)")
            tmp.replace(dest)
            return
        except Exception as e:
            last_err = e
            try:
                if tmp.exists():
                    tmp.unlink()
            except Exception:
                pass
            if attempt < retries:
                time.sleep(1.5 * attempt)
    raise RuntimeError(f"failed to download {url}: {last_err}")


def tools_paths(args: argparse.Namespace) -> dict[str, Path]:
    project = Path(args.project).expanduser().resolve()
    tools_root = (project / args.tools_dir).resolve() if not Path(args.tools_dir).is_absolute() else Path(args.tools_dir)
    tts = tools_root / "tts"
    win = sys.platform == "win32"
    return {
        "project": project,
        "tools_root": tools_root,
        "tts": tts,
        "venv": tts / "venv",
        "models": tts / "models",
        "bin": tts / "bin",
        "espeak": tts / "espeak",
        "ffmpeg": tts / "ffmpeg",
        "out": tts / "out",
        "ruaccent": tts / "ruaccent",
        "ruaccent_python": tts / "ruaccent" / "venv" / ("Scripts/python.exe" if win else "bin/python"),
        "ruaccent_cache": tts / "ruaccent" / "cache",
        "python": tts / "venv" / ("Scripts/python.exe" if win else "bin/python"),
        "piper": tts / "venv" / ("Scripts/piper.exe" if win else "bin/piper"),
        "espeak_wrapper": tts / "bin" / ("espeak-ng.exe" if win else "espeak-ng"),
    }


def install_piper(paths: dict[str, Path], force: bool) -> Path:
    tts: Path = paths["tts"]
    venv_dir: Path = paths["venv"]
    py: Path = paths["python"]
    piper: Path = paths["piper"]
    tts.mkdir(parents=True, exist_ok=True)
    if force and venv_dir.exists():
        shutil.rmtree(venv_dir)
    if not py.exists():
        log(f"creating venv: {venv_dir}")
        venv.EnvBuilder(with_pip=True).create(venv_dir)
    log("installing/updating piper-tts into local venv (no cache)")
    r = run(
        [str(py), "-m", "pip", "install", "--no-cache-dir", "--disable-pip-version-check", "--upgrade", "piper-tts"],
        env={"PIP_CACHE_DIR": str(Path(tempfile.gettempdir()) / "opencode-tts-pip-cache")},
        timeout=900,
    )
    if r.returncode != 0:
        raise RuntimeError(f"pip install piper-tts failed:\n{r.stdout[-2000:]}\n{r.stderr[-2000:]}")
    if not piper.exists():
        raise RuntimeError(f"piper binary not found after install: {piper}")
    if not check_cmd([str(piper), "--version"]):
        raise RuntimeError("piper --version failed after install")
    log(f"piper ready: {piper}")
    return piper


def install_models(paths: dict[str, Path], voices: list[str], force: bool) -> list[Path]:
    models: Path = paths["models"]
    models.mkdir(parents=True, exist_ok=True)
    result: list[Path] = []
    for v in voices:
        if v not in VOICE_URLS:
            raise RuntimeError(f"unknown voice '{v}'; available: {', '.join(VOICE_URLS)}")
        base = VOICE_URLS[v]
        for ext, min_size in ((".onnx.json", 256), (".onnx", 1_000_000)):
            dest = models / f"ru_RU-{v}-medium{ext}"
            if force and dest.exists():
                dest.unlink()
            download(base + ext, dest, min_size=min_size)
            if ext == ".onnx.json":
                try:
                    cfg = json.loads(dest.read_text(encoding="utf-8"))
                    if not isinstance(cfg, dict) or "audio" not in cfg:
                        raise ValueError("missing audio config")
                except Exception as e:
                    raise RuntimeError(f"bad model config {dest}: {e}")
            result.append(dest)
        log(f"voice ready: {v} ({models / f'ru_RU-{v}-medium.onnx'})")
    return result


def write_espeak_wrapper(paths: dict[str, Path]) -> Path:
    root = paths["espeak"]
    wrapper = paths["bin"] / "espeak-ng"
    wrapper.parent.mkdir(parents=True, exist_ok=True)
    data = root / "usr/share/espeak-ng-data"
    if not data.exists():
        data = root / "usr/lib/x86_64-linux-gnu/espeak-ng-data"
    libdir = root / "usr/lib/x86_64-linux-gnu"
    exe = root / "usr/bin/espeak-ng"
    script = f"""#!/bin/sh
export ESPEAK_DATA_PATH="{data}"
export LD_LIBRARY_PATH="{libdir}${{LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}}"
exec "{exe}" "$@"
"""
    wrapper.write_text(script, encoding="utf-8")
    wrapper.chmod(0o755)
    return wrapper


def install_espeak_linux(paths: dict[str, Path]) -> Path:
    existing = shutil.which("espeak-ng") or shutil.which("espeak")
    if existing and check_cmd([existing, "--version"]):
        log(f"espeak-ng already in PATH: {existing}")
        return Path(existing)
    wrapper: Path = paths["espeak_wrapper"]
    if wrapper.exists() and check_cmd([str(wrapper), "--version"]):
        log(f"espeak-ng local wrapper ready: {wrapper}")
        return wrapper
    espeak_root: Path = paths["espeak"]
    if espeak_root.exists() and (espeak_root / "usr/bin/espeak-ng").exists():
        try:
            w = write_espeak_wrapper(paths)
            if check_cmd([str(w), "--version"]):
                log(f"espeak-ng extracted locally: {w}")
                return w
        except Exception:
            pass
    apt = shutil.which("apt-get")
    dpkg = shutil.which("dpkg-deb")
    if apt and dpkg:
        log("espeak-ng not found in PATH; downloading Debian packages (no root) and extracting locally")
        with tempfile.TemporaryDirectory(prefix="espeak-debs-") as td:
            td_path = Path(td)
            r = run([apt, "download", *ESPEAK_DEBS], cwd=td_path, timeout=300)
            if r.returncode != 0:
                raise RuntimeError(f"apt-get download failed: {r.stderr[-500:]}")
            espeak_root.mkdir(parents=True, exist_ok=True)
            for deb in sorted(td_path.glob("*.deb")):
                x = run([dpkg, "-x", str(deb), str(espeak_root)], timeout=120)
                if x.returncode != 0:
                    raise RuntimeError(f"dpkg-deb extract failed for {deb.name}: {x.stderr[-300:]}")
        w = write_espeak_wrapper(paths)
        if not check_cmd([str(w), "--version"]):
            raise RuntimeError("extracted espeak-ng --version failed")
        log(f"espeak-ng ready: {w}")
        return w
    raise RuntimeError(
        "espeak-ng not found and apt-get/dpkg-deb unavailable; install espeak-ng manually "
        "and pass its path via options.espeakBin or TTS_ESPEAK_BIN"
    )


def install_espeak_windows(paths: dict[str, Path]) -> Path:
    for name in ("espeak-ng.exe", "espeak-ng"):
        exe = shutil.which(name)
        if exe and check_cmd([exe, "--version"]):
            log(f"espeak-ng already in PATH: {exe}")
            return Path(exe)
    local = paths["espeak_wrapper"]
    if local.exists() and check_cmd([str(local), "--version"]):
        return local
    espeak_root: Path = paths["espeak"]
    candidates = list(espeak_root.rglob("espeak-ng.exe")) if espeak_root.exists() else []
    if candidates and check_cmd([str(candidates[0]), "--version"]):
        log(f"espeak-ng local exe ready: {candidates[0]}")
        return candidates[0]
    log("espeak-ng not found; downloading Windows MSI and extracting administratively")
    espeak_root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="espeak-msi-") as td:
        msi = Path(td) / "espeak-ng.msi"
        download(ESPEAK_MSI, msi, min_size=1_000_000)
        r = run(["msiexec", "/a", str(msi), "/qn", f"TARGETDIR={espeak_root}"], timeout=300)
        if r.returncode != 0:
            raise RuntimeError(f"msiexec administrative extract failed (code {r.returncode})")
    candidates = sorted(espeak_root.rglob("espeak-ng.exe"))
    if not candidates:
        raise RuntimeError("espeak-ng.exe not found after MSI extraction")
    exe = candidates[0]
    if not check_cmd([str(exe), "--version"]):
        raise RuntimeError(f"extracted espeak-ng failed to start: {exe}")
    paths["bin"].mkdir(parents=True, exist_ok=True)
    wrapper = paths["bin"] / "espeak-ng.cmd"
    wrapper.write_text(f'@echo off\r\n"{exe}" %*\r\n', encoding="utf-8")
    log(f"espeak-ng ready: {exe}")
    return exe


def has_ffmpeg_opus(ffmpeg: str) -> bool:
    try:
        r = run([ffmpeg, "-hide_banner", "-encoders"], timeout=30)
        return r.returncode == 0 and "libopus" in (r.stdout + r.stderr)
    except Exception:
        return False


def install_ffmpeg(paths: dict[str, Path], force: bool) -> Path:
    system = shutil.which("ffmpeg")
    if system and has_ffmpeg_opus(system):
        log(f"ffmpeg with libopus ready: {system}")
        return Path(system)
    local_win = next((p for p in paths["ffmpeg"].rglob("ffmpeg.exe")), None) if paths["ffmpeg"].exists() else None
    local_unix = paths["ffmpeg"] / "ffmpeg"
    local = local_win or (local_unix if local_unix.exists() else None)
    if local and not force and has_ffmpeg_opus(str(local)):
        log(f"ffmpeg local ready: {local}")
        return local
    if sys.platform == "win32":
        log("ffmpeg not found; downloading Windows essentials build into .tools/tts/ffmpeg")
        paths["ffmpeg"].mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="ffmpeg-win-") as td:
            z = Path(td) / "ffmpeg.zip"
            download(FFMPEG_WIN_ZIP, z, min_size=5_000_000)
            with zipfile.ZipFile(z) as zf:
                zf.extractall(paths["ffmpeg"])
        exe = next(paths["ffmpeg"].rglob("ffmpeg.exe"), None)
        if not exe or not has_ffmpeg_opus(str(exe)):
            raise RuntimeError("downloaded Windows ffmpeg failed libopus check")
        log(f"ffmpeg ready: {exe}")
        return exe
    if sys.platform.startswith("linux") and platform.machine() in ("x86_64", "amd64"):
        log("ffmpeg with libopus not found; downloading static Linux build into .tools/tts/ffmpeg")
        paths["ffmpeg"].mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="ffmpeg-linux-") as td:
            tar_path = Path(td) / "ffmpeg.tar.xz"
            download(FFMPEG_LINUX_TAR, tar_path, min_size=5_000_000)
            with tarfile.open(tar_path, "r:xz") as tf:
                for m in tf.getmembers():
                    if m.name.endswith("/ffmpeg") or m.name == "ffmpeg":
                        m.name = "ffmpeg"
                        tf.extract(m, paths["ffmpeg"])
                        break
        exe = paths["ffmpeg"] / "ffmpeg"
        exe.chmod(0o755)
        if not has_ffmpeg_opus(str(exe)):
            raise RuntimeError("downloaded static ffmpeg failed libopus check")
        log(f"ffmpeg ready: {exe}")
        return exe
    raise RuntimeError(
        "ffmpeg with libopus not found; install ffmpeg (apt/brew/winget) or pass ffmpegBin / TTS_FFMPEG_BIN"
    )


def install_ruaccent(paths: dict[str, Path], force: bool) -> Path:
    base: Path = paths["ruaccent"]
    venv_dir = base / "venv"
    py: Path = paths["ruaccent_python"]
    cache: Path = paths["ruaccent_cache"]
    base.mkdir(parents=True, exist_ok=True)
    cache.mkdir(parents=True, exist_ok=True)
    if force and venv_dir.exists():
        shutil.rmtree(venv_dir)
    if not py.exists():
        log(f"creating ruaccent venv: {venv_dir}")
        venv.EnvBuilder(with_pip=True).create(venv_dir)
    r = run(
        [str(py), "-m", "pip", "install", "--no-cache-dir", "--disable-pip-version-check", "--upgrade", "ruaccent"],
        env={"PIP_CACHE_DIR": str(Path(tempfile.gettempdir()) / "opencode-tts-pip-cache")},
        timeout=900,
    )
    if r.returncode != 0:
        raise RuntimeError(f"pip install ruaccent failed:\n{r.stdout[-2000:]}\n{r.stderr[-2000:]}")
    script = Path(__file__).resolve().parent / "ruaccent_text.py"
    v = subprocess.run(
        [str(py), str(script), "--cache", str(cache), "--text", "Привет! Это проверка ударений и ёлки."],
        capture_output=True,
        text=True,
        timeout=600,
        env={**os.environ, "RUACCENT_CACHE": str(cache)},
    )
    if v.returncode != 0 or "+" not in v.stdout:
        raise RuntimeError(f"ruaccent verification failed: {v.stderr[-500:] or v.stdout[-500:]}")
    log(f"ruaccent ready: {py} (cache {cache})")
    return py


def verify(paths: dict[str, Path], piper: Path | None, models: list[Path], espeak: Path | None, ffmpeg: Path | None, ruaccent_python: Path | None = None) -> bool:
    ok = True
    log("--- verification ---")
    if piper:
        log(f"piper: {piper} -> {check_cmd([str(piper), '--version'])}")
    if models:
        onnx = [m for m in models if m.suffix == ".onnx" and m.exists() and m.stat().st_size > 1_000_000]
        log(f"models: {len(onnx)} ready ({', '.join(m.name for m in onnx)})")
        if not onnx:
            ok = False
    if ruaccent_python and ruaccent_python.exists():
        script = Path(__file__).resolve().parent / "ruaccent_text.py"
        rr = subprocess.run(
            [str(ruaccent_python), str(script), "--cache", str(paths["ruaccent_cache"]), "--text", "Замок висит на двери."],
            capture_output=True, text=True, timeout=300,
            env={**os.environ, "RUACCENT_CACHE": str(paths["ruaccent_cache"])},
        )
        good = rr.returncode == 0 and "+" in rr.stdout
        log(f"ruaccent: {ruaccent_python} -> {good}")
        if good:
            log(f"ruaccent sample: {rr.stdout.strip()}")
        ok = ok and good
    else:
        log("ruaccent: NOT FOUND (stress analysis unavailable)")
        ok = False
    if espeak:
        good = check_cmd([str(espeak), "--version"])
        log(f"espeak-ng: {espeak} -> {good}")
        ok = ok and good
    else:
        log("espeak-ng: NOT FOUND (fallback unavailable)")
        ok = False
    if ffmpeg:
        good = has_ffmpeg_opus(str(ffmpeg))
        log(f"ffmpeg (libopus): {ffmpeg} -> {good}")
        ok = ok and good
    else:
        log("ffmpeg: NOT FOUND")
        ok = False

    with tempfile.TemporaryDirectory(prefix="tts-verify-") as td:
        td_path = Path(td)
        text = "Привет! Это проверка синтеза речи."
        (td_path / "text.txt").write_text(text, encoding="utf-8")
        wav = td_path / "verify.wav"
        synthesized = False
        if piper:
            onnx = next((m for m in models if m.suffix == ".onnx" and m.exists()), None)
            if onnx:
                r = subprocess.run(
                    [str(piper), "--model", str(onnx), "--output_file", str(wav)],
                    input=text,
                    text=True,
                    capture_output=True,
                    timeout=120,
                )
                if r.returncode == 0 and wav.exists() and wav.stat().st_size > 1000:
                    log(f"piper synthesized test wav: {wav.stat().st_size} bytes")
                    synthesized = True
                else:
                    log(f"piper test failed: {r.stderr[-300:]}")
                    ok = False
        if espeak and not synthesized:
            r = subprocess.run(
                [str(espeak), "-v", "ru", "-f", str(td_path / "text.txt"), "-w", str(wav)],
                capture_output=True,
                text=True,
                timeout=60,
            )
            if r.returncode == 0 and wav.exists() and wav.stat().st_size > 1000:
                log(f"espeak synthesized test wav: {wav.stat().st_size} bytes")
                synthesized = True
            else:
                log(f"espeak test failed: {r.stderr[-300:]}")
                ok = False
        if synthesized and ffmpeg:
            ogg = td_path / "verify.ogg"
            r = subprocess.run(
                [str(ffmpeg), "-hide_banner", "-loglevel", "error", "-y", "-i", str(wav),
                 "-c:a", "libopus", "-b:a", "32k", "-ar", "48000", "-ac", "1", str(ogg)],
                capture_output=True,
                text=True,
                timeout=120,
            )
            if r.returncode == 0 and ogg.exists() and ogg.stat().st_size > 500:
                log(f"ffmpeg ogg/opus conversion ok: {ogg.stat().st_size} bytes")
            else:
                log(f"ffmpeg conversion failed: {r.stderr[-300:]}")
                ok = False
        elif not synthesized:
            log("no engine synthesized test wav")
            ok = False
    log("verification: OK" if ok else "verification: FAILED")
    return ok


def main() -> int:
    ap = argparse.ArgumentParser(description="Install local TTS stack for opencode-tts-plugin")
    ap.add_argument("--project", default=os.getcwd(), help="Project directory (default: current directory)")
    ap.add_argument("--tools-dir", default=".tools", help="Tools directory inside project (default: .tools)")
    ap.add_argument("--voices", default=",".join(DEFAULT_VOICES), help="Comma-separated piper ru voices (default: irina,denis,natasha)")
    ap.add_argument("--skip-piper", action="store_true", help="Do not install/update piper venv")
    ap.add_argument("--skip-models", action="store_true", help="Do not download voice models")
    ap.add_argument("--skip-espeak", action="store_true", help="Do not install espeak-ng fallback")
    ap.add_argument("--skip-ffmpeg", action="store_true", help="Do not install ffmpeg")
    ap.add_argument("--skip-ruaccent", action="store_true", help="Do not install ruaccent stress analyzer")
    ap.add_argument("--verify-only", action="store_true", help="Only verify existing installation")
    ap.add_argument("--no-verify", action="store_true", help="Skip verification")
    ap.add_argument("--force", action="store_true", help="Reinstall piper venv / redownload missing artifacts")
    args = ap.parse_args()

    paths = tools_paths(args)
    paths["tts"].mkdir(parents=True, exist_ok=True)
    voices = [v.strip() for v in args.voices.split(",") if v.strip()]

    piper: Path | None = None
    models: list[Path] = []
    espeak: Path | None = None
    ffmpeg: Path | None = None
    ruaccent_python: Path | None = None

    try:
        if not args.verify_only:
            if not args.skip_piper:
                piper = install_piper(paths, args.force)
            if not args.skip_models:
                models = install_models(paths, voices, args.force)
            if not args.skip_espeak:
                espeak = install_espeak_windows(paths) if sys.platform == "win32" else install_espeak_linux(paths)
            if not args.skip_ffmpeg:
                ffmpeg = install_ffmpeg(paths, args.force)
            if not args.skip_ruaccent:
                ruaccent_python = install_ruaccent(paths, args.force)

        # detect existing if verify-only or skipped
        if piper is None and paths["piper"].exists():
            piper = paths["piper"]
        elif piper is None:
            cand = shutil.which("piper")
            piper = Path(cand) if cand else None
        if not models and paths["models"].exists():
            for v in voices:
                j = paths["models"] / f"ru_RU-{v}-medium.onnx.json"
                m = paths["models"] / f"ru_RU-{v}-medium.onnx"
                if j.exists() and m.exists():
                    models.extend([j, m])
            if not models:
                models = sorted(paths["models"].glob("*.onnx"))
        if espeak is None:
            for cand in [paths["espeak_wrapper"], Path(shutil.which("espeak-ng") or ""), Path(shutil.which("espeak") or "")]:
                if str(cand) and cand.exists() and check_cmd([str(cand), "--version"]):
                    espeak = cand
                    break
            if espeak is None and paths["espeak"].exists():
                exe = next(paths["espeak"].rglob("espeak-ng.exe" if sys.platform == "win32" else "espeak-ng"), None)
                if exe and check_cmd([str(exe), "--version"]):
                    espeak = exe
        if ruaccent_python is None and paths["ruaccent_python"].exists():
            ruaccent_python = paths["ruaccent_python"]
        if ffmpeg is None:
            cand = shutil.which("ffmpeg")
            if cand and has_ffmpeg_opus(cand):
                ffmpeg = Path(cand)
            else:
                local = next(paths["ffmpeg"].rglob("ffmpeg.exe"), None) if paths["ffmpeg"].exists() else None
                local = local or (paths["ffmpeg"] / "ffmpeg" if (paths["ffmpeg"] / "ffmpeg").exists() else None)
                if local and has_ffmpeg_opus(str(local)):
                    ffmpeg = local

        paths_payload = {
            "version": VERSION,
            "piper_bin": str(piper) if piper else None,
            "models_dir": str(paths["models"]),
            "piper_model": str(models[-2] if len(models) >= 2 and models[-1].suffix == ".onnx" else (models[0] if models and models[0].suffix == ".onnx" else "")),
            "espeak_bin": str(espeak) if espeak else None,
            "ffmpeg_bin": str(ffmpeg) if ffmpeg else None,
            "out_dir": str(paths["out"]),
            "ruaccent_python": str(ruaccent_python) if ruaccent_python else None,
            "ruaccent_cache": str(paths["ruaccent_cache"]),
        }
        # better piper_model: first .onnx
        onnx_files = [m for m in models if m.suffix == ".onnx"]
        if onnx_files:
            paths_payload["piper_model"] = str(onnx_files[0])
        (paths["tts"] / "tts_paths.json").write_text(json.dumps(paths_payload, ensure_ascii=False, indent=2), encoding="utf-8")
        log(f"wrote {paths['tts'] / 'tts_paths.json'}")

        if args.no_verify:
            return 0
        ok = verify(paths, piper, models, espeak, ffmpeg, ruaccent_python)
        return 0 if ok else 1
    except Exception as e:
        log(f"ERROR: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
