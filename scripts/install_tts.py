#!/usr/bin/env python3
"""Cross-platform TTS installer for opencode-tts-plugin (Silero TTS primary, espeak-ng fallback).

Installs without root into <project>/.tools/tts:
  - Silero TTS v4_ru venv (torch CPU + numpy + omegaconf) and model cache;
  - ruaccent venv + small stress/ё model cache (~143 MB);
  - espeak-ng fallback (local extraction on Linux / MSI extract on Windows / PATH);
  - ffmpeg with libopus (existing or local static build fallback);
  - verifies Silero + ruaccent -> WAV -> ogg/opus and writes tts_paths.json.

Usage:
  python3 scripts/install_tts.py [--project DIR] [--tools-dir .tools]
      [--skip-silero] [--skip-ruaccent] [--skip-espeak] [--skip-ffmpeg]
      [--verify-only] [--no-verify] [--force]
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import shlex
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

VERSION = "0.2.0"
ESPEAK_MSI = "https://github.com/espeak-ng/espeak-ng/releases/download/1.52.0/espeak-ng.msi"
FFMPEG_WIN_ZIP = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"
FFMPEG_LINUX_TAR = "https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz"
ESPEAK_DEBS = ["espeak-ng", "libespeak-ng1", "libpcaudio0", "libsonic0", "espeak-ng-data"]
TORCH_CPU_INDEX = "https://download.pytorch.org/whl/cpu"


def log(msg: str) -> None:
    print(f"[tts-install] {msg}", flush=True)


def find_local_binary(root: Path, names: tuple[str, ...]) -> Path | None:
    """Find a local binary directly under root or recursively in nested archive dirs."""
    if not root.exists():
        return None
    for name in names:
        direct = root / name
        if direct.is_file():
            return direct
    for name in names:
        matches = sorted(p for p in root.rglob(name) if p.is_file())
        if matches:
            return matches[0]
    return None


def safe_extract_zip(zip_path: Path, dest: Path) -> None:
    """Extract a zip without path traversal/symlink escapes (zip-slip protection)."""
    dest_resolved = dest.resolve()
    dest_resolved.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path) as zf:
        for info in zf.infolist():
            name = info.filename.replace("\\", "/")
            if name.startswith("/") or (len(name) >= 2 and name[1] == ":"):
                raise RuntimeError(f"unsafe zip member (absolute path): {info.filename}")
            parts = [p for p in name.split("/") if p not in ("", ".")]
            if any(p == ".." for p in parts):
                raise RuntimeError(f"unsafe zip member (path traversal): {info.filename}")
            target = (dest_resolved / name).resolve()
            if target != dest_resolved and dest_resolved not in target.parents:
                raise RuntimeError(f"unsafe zip member (escapes destination): {info.filename}")
            mode = (info.external_attr >> 16) & 0o170000
            if mode == 0o120000:
                raise RuntimeError(f"unsafe zip member (symlink): {info.filename}")
            if info.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, open(target, "wb") as dst:
                shutil.copyfileobj(src, dst)


def safe_extract_tar_member(tf: tarfile.TarFile, member: tarfile.TarInfo, dest: Path, new_name: str) -> None:
    """Extract a single regular tar member into dest with traversal checks and data filter."""
    name = member.name.replace("\\", "/")
    parts = [p for p in name.split("/") if p not in ("", ".")]
    if name.startswith("/") or ".." in parts or not member.isfile():
        raise RuntimeError(f"unsafe tar member: {member.name}")
    member.name = new_name
    try:
        tf.extract(member, dest, filter="data")
    except TypeError:
        # Python < 3.12 (or tarfile without extraction filters): member already validated.
        tf.extract(member, dest)


def run(cmd: list[str], *, cwd: Path | None = None, env: dict[str, str] | None = None, timeout: int = 900) -> subprocess.CompletedProcess:
    full_env = os.environ.copy()
    if env:
        full_env.update(env)
    return subprocess.run(cmd, cwd=str(cwd) if cwd else None, env=full_env, capture_output=True, text=True, timeout=timeout)


def check_cmd(cmd: list[str], timeout: int = 60) -> bool:
    try:
        return run(cmd, timeout=timeout).returncode == 0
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
            with urllib.request.urlopen(req, timeout=180) as r, open(tmp, "wb") as f:
                total = int(r.headers.get("Content-Length") or 0)
                done = 0
                while True:
                    chunk = r.read(1024 * 256)
                    if not chunk:
                        break
                    f.write(chunk)
                    done += len(chunk)
                    if not quiet and total > 0 and done % (16 * 1024 * 1024) < 1024 * 256:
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
        "out": tts / "out",
        "silero": tts / "silero",
        "silero_venv": tts / "silero" / "venv",
        "silero_python": tts / "silero" / "venv" / ("Scripts/python.exe" if win else "bin/python"),
        "silero_script": tts / "silero" / "tts_silero.py",
        "silero_cache": tts / "silero" / "cache",
        "ruaccent": tts / "ruaccent",
        "ruaccent_venv": tts / "ruaccent" / "venv",
        "ruaccent_python": tts / "ruaccent" / "venv" / ("Scripts/python.exe" if win else "bin/python"),
        "ruaccent_cache": tts / "ruaccent" / "cache",
        "bin": tts / "bin",
        "espeak": tts / "espeak",
        "espeak_wrapper": tts / "bin" / ("espeak-ng.exe" if win else "espeak-ng"),
        "ffmpeg": tts / "ffmpeg",
    }


def ensure_venv(venv_dir: Path, python_path: Path, force: bool) -> None:
    if force and venv_dir.exists():
        shutil.rmtree(venv_dir)
    if not python_path.exists():
        log(f"creating venv: {venv_dir}")
        venv_dir.parent.mkdir(parents=True, exist_ok=True)
        venv.EnvBuilder(with_pip=True).create(venv_dir)


def pip_install(py: Path, packages: list[str], extra: list[str] | None = None) -> None:
    cmd = [str(py), "-m", "pip", "install", "--no-cache-dir", "--disable-pip-version-check", "--upgrade", *(extra or []), *packages]
    r = run(cmd, env={"PIP_CACHE_DIR": str(Path(tempfile.gettempdir()) / "opencode-tts-pip-cache")}, timeout=1800)
    if r.returncode != 0:
        raise RuntimeError(f"pip install failed: {' '.join(packages)}\n{r.stdout[-2000:]}\n{r.stderr[-2000:]}")


def install_silero(paths: dict[str, Path], force: bool) -> Path:
    py = paths["silero_python"]
    ensure_venv(paths["silero_venv"], py, force)
    log("installing Silero TTS deps into .tools/tts/silero/venv (torch CPU, numpy, omegaconf)")
    # torch must come from the CPU index only; numpy/omegaconf must resolve from PyPI.
    pip_install(py, ["torch"], extra=["--index-url", TORCH_CPU_INDEX])
    pip_install(py, ["numpy>=1.26", "omegaconf"])
    script_src = Path(__file__).resolve().parent / "silero_tts.py"
    shutil.copyfile(script_src, paths["silero_script"])
    log(f"copying Silero wrapper: {paths['silero_script']}")
    cache = paths["silero_cache"]
    cache.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="silero-verify-") as td:
        t = Path(td)
        (t / "in.txt").write_text("Привет! Это проверка.", encoding="utf-8")
        r = run(
            [str(py), str(paths["silero_script"]), "-p", "aidar", "-i", str(t / "in.txt"), "-o", str(t / "out.wav"),
             "--sample-rate", "48000", "--model", "v4_ru", "--cache-dir", str(cache)],
            timeout=1800,
        )
        if r.returncode != 0 or not (t / "out.wav").exists() or (t / "out.wav").stat().st_size < 1000:
            raise RuntimeError(f"Silero test synthesis failed: {r.stderr[-800:] or r.stdout[-800:]}")
    log(f"Silero v4_ru ready: {py} (cache {cache})")
    return py


def install_ruaccent(paths: dict[str, Path], force: bool) -> Path:
    py = paths["ruaccent_python"]
    cache = paths["ruaccent_cache"]
    ensure_venv(paths["ruaccent_venv"], py, force)
    cache.mkdir(parents=True, exist_ok=True)
    log("installing ruaccent into .tools/tts/ruaccent/venv")
    pip_install(py, ["ruaccent"])
    script = Path(__file__).resolve().parent / "ruaccent_text.py"
    v = run(
        [str(py), str(script), "--cache", str(cache), "--text", "Привет! Это проверка ударений и ёлки."],
        env={"RUACCENT_CACHE": str(cache)},
        timeout=900,
    )
    if v.returncode != 0 or "+" not in v.stdout:
        raise RuntimeError(f"ruaccent verification failed: {v.stderr[-600:] or v.stdout[-600:]}")
    log(f"ruaccent ready: {py} (cache {cache})")
    return py


def write_espeak_wrapper(paths: dict[str, Path]) -> Path:
    root = paths["espeak"]
    wrapper = paths["bin"] / "espeak-ng"
    wrapper.parent.mkdir(parents=True, exist_ok=True)
    data = root / "usr/share/espeak-ng-data"
    if not data.exists():
        data = root / "usr/lib/x86_64-linux-gnu/espeak-ng-data"
    libdir = root / "usr/lib/x86_64-linux-gnu"
    exe = root / "usr/bin/espeak-ng"
    wrapper.write_text(
        f"#!/bin/sh\nexport ESPEAK_DATA_PATH={shlex.quote(str(data))}\n"
        f'export LD_LIBRARY_PATH={shlex.quote(str(libdir))}"${{LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}}"\n'
        f'exec {shlex.quote(str(exe))} "$@"\n',
        encoding="utf-8",
    )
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
    root: Path = paths["espeak"]
    if root.exists() and (root / "usr/bin/espeak-ng").exists():
        w = write_espeak_wrapper(paths)
        if check_cmd([str(w), "--version"]):
            log(f"espeak-ng local ready: {w}")
            return w
    apt = shutil.which("apt-get")
    dpkg = shutil.which("dpkg-deb")
    if apt and dpkg:
        log("espeak-ng fallback: downloading Debian packages (no root) and extracting locally")
        with tempfile.TemporaryDirectory(prefix="espeak-debs-") as td:
            td_path = Path(td)
            r = run([apt, "download", *ESPEAK_DEBS], cwd=td_path, timeout=300)
            if r.returncode != 0:
                raise RuntimeError(f"apt-get download failed: {r.stderr[-500:]}")
            root.mkdir(parents=True, exist_ok=True)
            for deb in sorted(td_path.glob("*.deb")):
                x = run([dpkg, "-x", str(deb), str(root)], timeout=120)
                if x.returncode != 0:
                    raise RuntimeError(f"dpkg-deb extract failed for {deb.name}: {x.stderr[-300:]}")
        w = write_espeak_wrapper(paths)
        if not check_cmd([str(w), "--version"]):
            raise RuntimeError("extracted espeak-ng --version failed")
        log(f"espeak-ng ready: {w}")
        return w
    raise RuntimeError("espeak-ng not found; install manually or pass options.espeakBin / TTS_ESPEAK_BIN")


def install_espeak_windows(paths: dict[str, Path]) -> Path:
    for name in ("espeak-ng.exe", "espeak-ng"):
        exe = shutil.which(name)
        if exe and check_cmd([exe, "--version"]):
            log(f"espeak-ng already in PATH: {exe}")
            return Path(exe)
    root: Path = paths["espeak"]
    local = find_local_binary(root, ("espeak-ng.exe",))
    if local and check_cmd([str(local), "--version"]):
        log(f"espeak-ng local ready: {local}")
        return local
    log("espeak-ng fallback: downloading Windows MSI and extracting administratively")
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="espeak-msi-") as td:
        msi = Path(td) / "espeak-ng.msi"
        download(ESPEAK_MSI, msi, min_size=1_000_000)
        r = run(["msiexec", "/a", str(msi), "/qn", f"TARGETDIR={root}"], timeout=300)
        if r.returncode != 0:
            raise RuntimeError(f"msiexec administrative extract failed (code {r.returncode})")
    extracted = find_local_binary(root, ("espeak-ng.exe",))
    if not extracted or not check_cmd([str(extracted), "--version"]):
        raise RuntimeError("espeak-ng.exe not found/working after MSI extraction")
    log(f"espeak-ng ready: {extracted}")
    return extracted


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
    local_names = ("ffmpeg.exe", "ffmpeg") if sys.platform == "win32" else ("ffmpeg",)
    local = find_local_binary(paths["ffmpeg"], local_names)
    if local and not force and has_ffmpeg_opus(str(local)):
        log(f"ffmpeg local ready: {local}")
        return local
    if sys.platform == "win32":
        log("ffmpeg not found; downloading Windows essentials zip into .tools/tts/ffmpeg")
        paths["ffmpeg"].mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="ffmpeg-win-") as td:
            z = Path(td) / "ffmpeg.zip"
            download(FFMPEG_WIN_ZIP, z, min_size=5_000_000)
            safe_extract_zip(z, paths["ffmpeg"])
        exe = find_local_binary(paths["ffmpeg"], ("ffmpeg.exe",))
        if not exe or not has_ffmpeg_opus(str(exe)):
            raise RuntimeError("downloaded Windows ffmpeg failed libopus check")
        log(f"ffmpeg ready: {exe}")
        return exe
    if sys.platform.startswith("linux") and platform.machine() in ("x86_64", "amd64"):
        log("ffmpeg not found; downloading static Linux build into .tools/tts/ffmpeg")
        paths["ffmpeg"].mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="ffmpeg-linux-") as td:
            tar_path = Path(td) / "ffmpeg.tar.xz"
            download(FFMPEG_LINUX_TAR, tar_path, min_size=5_000_000)
            with tarfile.open(tar_path, "r:xz") as tf:
                for m in tf.getmembers():
                    if m.name.endswith("/ffmpeg") or m.name == "ffmpeg":
                        safe_extract_tar_member(tf, m, paths["ffmpeg"], "ffmpeg")
                        break
        exe = paths["ffmpeg"] / "ffmpeg"
        exe.chmod(0o755)
        if not has_ffmpeg_opus(str(exe)):
            raise RuntimeError("downloaded static ffmpeg failed libopus check")
        log(f"ffmpeg ready: {exe}")
        return exe
    raise RuntimeError("ffmpeg with libopus not found; install ffmpeg or pass ffmpegBin / TTS_FFMPEG_BIN")


def verify(
    paths: dict[str, Path],
    silero_python: Path | None,
    modes: set[str],
) -> bool:
    ok = True
    log("--- verification ---")
    silero_py = silero_python or (paths["silero_python"] if paths["silero_python"].exists() else None)
    silero_script = Path(__file__).resolve().parent / "silero_tts.py"
    ru_py = paths["ruaccent_python"] if paths["ruaccent_python"].exists() else None
    ru_script = Path(__file__).resolve().parent / "ruaccent_text.py"
    espeak = paths["espeak_wrapper"] if paths["espeak_wrapper"].exists() else None
    if not espeak:
        espeak = find_local_binary(paths["espeak"], ("espeak-ng.exe", "espeak-ng"))
    if not espeak:
        espeak_path = shutil.which("espeak-ng") or shutil.which("espeak")
        espeak = Path(espeak_path) if espeak_path else None
    ffmpeg_path = shutil.which("ffmpeg")
    local_ff = find_local_binary(paths["ffmpeg"], ("ffmpeg.exe", "ffmpeg"))
    ffmpeg = Path(ffmpeg_path) if ffmpeg_path else local_ff

    if "silero" in modes:
        if not silero_py or not paths["silero_script"].exists():
            log("silero: NOT FOUND")
            ok = False
        else:
            with tempfile.TemporaryDirectory(prefix="silero-verify-") as td:
                t = Path(td)
                (t / "in.txt").write_text("Привет! Это проверка.", encoding="utf-8")
                r = run([str(silero_py), str(silero_script), "-p", "aidar", "-i", str(t / "in.txt"), "-o", str(t / "out.wav"), "--cache-dir", str(paths["silero_cache"])], timeout=1800)
                good = r.returncode == 0 and (t / "out.wav").exists() and (t / "out.wav").stat().st_size > 1000
                log(f"silero: {silero_py} -> {good}")
                ok = ok and good
    if "ruaccent" in modes:
        if not ru_py:
            log("ruaccent: NOT FOUND")
            ok = False
        else:
            r = run([str(ru_py), str(ru_script), "--cache", str(paths["ruaccent_cache"]), "--text", "Замок висит на двери."], timeout=600)
            good = r.returncode == 0 and "+" in r.stdout
            log(f"ruaccent: {ru_py} -> {good}")
            if good:
                log(f"ruaccent sample: {r.stdout.strip()}")
            ok = ok and good
    if "espeak" in modes:
        good = bool(espeak and check_cmd([str(espeak), "--version"]))
        log(f"espeak-ng: {espeak} -> {good}")
        ok = ok and good
    if "ffmpeg" in modes:
        good = bool(ffmpeg and has_ffmpeg_opus(str(ffmpeg)))
        log(f"ffmpeg (libopus): {ffmpeg} -> {good}")
        ok = ok and good

    # end-to-end: ruaccent -> silero -> ffmpeg ogg/opus
    if silero_py and paths["silero_script"].exists() and ffmpeg and has_ffmpeg_opus(str(ffmpeg)):
        with tempfile.TemporaryDirectory(prefix="tts-e2e-") as td:
            t = Path(td)
            text = "Привет! Это проверка Silero и ruaccent."
            (t / "in.txt").write_text(text, encoding="utf-8")
            if ru_py:
                rr = run([str(ru_py), str(ru_script), "--cache", str(paths["ruaccent_cache"]), "--text", text], timeout=600)
                if rr.returncode == 0 and rr.stdout.strip():
                    (t / "in.txt").write_text(rr.stdout.strip(), encoding="utf-8")
            r = run([str(silero_py), str(silero_script), "-p", "aidar", "-i", str(t / "in.txt"), "-o", str(t / "out.wav"), "--cache-dir", str(paths["silero_cache"])], timeout=1800)
            ogg = t / "out.ogg"
            f = run([str(ffmpeg), "-hide_banner", "-loglevel", "error", "-y", "-i", str(t / "out.wav"), "-c:a", "libopus", "-b:a", "32k", "-ar", "48000", "-ac", "1", str(ogg)], timeout=120)
            good = r.returncode == 0 and (t / "out.wav").exists() and f.returncode == 0 and ogg.exists() and ogg.stat().st_size > 500
            log(f"e2e silero+ruaccent -> ogg/opus: {good} ({ogg.stat().st_size if ogg.exists() else 0} bytes)")
            ok = ok and good

    log("verification: OK" if ok else "verification: FAILED")
    return ok


def main() -> int:
    ap = argparse.ArgumentParser(description="Install local TTS stack for opencode-tts-plugin")
    ap.add_argument("--project", default=os.getcwd(), help="Project directory (default: current directory)")
    ap.add_argument("--tools-dir", default=".tools", help="Tools directory inside project (default: .tools)")
    ap.add_argument("--skip-silero", action="store_true", help="Do not install/update Silero TTS venv")
    ap.add_argument("--skip-ruaccent", action="store_true", help="Do not install/update ruaccent stress analyzer")
    ap.add_argument("--skip-espeak", action="store_true", help="Do not install espeak-ng fallback")
    ap.add_argument("--skip-ffmpeg", action="store_true", help="Do not install ffmpeg")
    ap.add_argument("--verify-only", action="store_true", help="Only verify existing installation")
    ap.add_argument("--no-verify", action="store_true", help="Skip verification")
    ap.add_argument("--force", action="store_true", help="Reinstall venvs / redownload missing artifacts")
    args = ap.parse_args()

    paths = tools_paths(args)
    paths["tts"].mkdir(parents=True, exist_ok=True)
    modes = {"silero", "ruaccent", "espeak", "ffmpeg"} - {
        m for m, flag in (("silero", args.skip_silero), ("ruaccent", args.skip_ruaccent), ("espeak", args.skip_espeak), ("ffmpeg", args.skip_ffmpeg)) if flag
    }
    silero_python: Path | None = None
    try:
        if not args.verify_only:
            if "silero" in modes:
                silero_python = install_silero(paths, args.force)
            if "ruaccent" in modes:
                install_ruaccent(paths, args.force)
            if "espeak" in modes:
                if sys.platform == "win32":
                    install_espeak_windows(paths)
                else:
                    install_espeak_linux(paths)
            if "ffmpeg" in modes:
                install_ffmpeg(paths, args.force)

        espeak_path = paths["espeak_wrapper"] if paths["espeak_wrapper"].exists() else None
        if not espeak_path:
            espeak_path = find_local_binary(paths["espeak"], ("espeak-ng.exe", "espeak-ng"))
        if not espeak_path:
            cand = shutil.which("espeak-ng") or shutil.which("espeak")
            espeak_path = Path(cand) if cand else None
        ffmpeg_path = shutil.which("ffmpeg")
        local_ff = find_local_binary(paths["ffmpeg"], ("ffmpeg.exe", "ffmpeg"))
        if not ffmpeg_path and local_ff:
            ffmpeg_path = str(local_ff)
        payload = {
            "version": VERSION,
            "engine": "silero",
            "silero_python": str(paths["silero_python"]) if paths["silero_python"].exists() else None,
            "silero_script": str(paths["silero_script"]),
            "silero_model": "v4_ru",
            "silero_cache": str(paths["silero_cache"]),
            "ruaccent_python": str(paths["ruaccent_python"]) if paths["ruaccent_python"].exists() else None,
            "ruaccent_cache": str(paths["ruaccent_cache"]),
            "espeak_bin": str(espeak_path) if espeak_path else None,
            "ffmpeg_bin": ffmpeg_path,
            "out_dir": str(paths["out"]),
        }
        (paths["tts"] / "tts_paths.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        log(f"wrote {paths['tts'] / 'tts_paths.json'}")
        if args.no_verify:
            return 0
        return 0 if verify(paths, silero_python, modes) else 1
    except Exception as e:
        log(f"ERROR: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
