#!/usr/bin/env python3
"""Tests for scripts/install_tts.py, scripts/silero_tts.py and scripts/ruaccent_text.py."""
from __future__ import annotations

import hashlib
import importlib.util
import os
import shlex
import stat
import subprocess
import sys
import tarfile
import tempfile
import types
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = ROOT / "scripts"


def load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


inst = load_module("install_tts_under_test", SCRIPTS / "install_tts.py")
silero = load_module("silero_tts_under_test", SCRIPTS / "silero_tts.py")


def test_local_binary_discovery_and_install_ffmpeg() -> None:
    with tempfile.TemporaryDirectory() as td:
        base = Path(td)
        args = types.SimpleNamespace(project=str(base), tools_dir=".tools")
        paths = inst.tools_paths(args)
        nested_ff = paths["ffmpeg"] / "ffmpeg-7.1-essentials_build" / "bin" / "ffmpeg.exe"
        nested_ff.parent.mkdir(parents=True)
        nested_ff.write_bytes(b"exe")
        assert inst.find_local_binary(paths["ffmpeg"], ("ffmpeg.exe",)) == nested_ff
        nested_es = paths["espeak"] / "espeak-ng-1.52" / "espeak-ng.exe"
        nested_es.parent.mkdir(parents=True)
        nested_es.write_bytes(b"exe")
        assert inst.find_local_binary(paths["espeak"], ("espeak-ng.exe",)) == nested_es

        local_name = "ffmpeg.exe" if sys.platform == "win32" else "ffmpeg"
        local_nested = paths["ffmpeg"] / "ffmpeg-7.1-essentials_build" / "bin" / local_name
        local_nested.parent.mkdir(parents=True, exist_ok=True)
        local_nested.write_bytes(b"exe")
        assert inst.find_local_binary(paths["ffmpeg"], (local_name,)) == local_nested
        orig_shutil = inst.shutil
        orig_has = inst.has_ffmpeg_opus
        try:
            inst.shutil = types.SimpleNamespace(which=lambda name: None)
            inst.has_ffmpeg_opus = lambda p: p == str(local_nested)
            found = inst.install_ffmpeg(paths, False)
            assert found == local_nested
        finally:
            inst.shutil = orig_shutil
            inst.has_ffmpeg_opus = orig_has


def test_zip_slip_and_tar_safety() -> None:
    with tempfile.TemporaryDirectory() as td:
        base = Path(td)
        good = base / "good.zip"
        with zipfile.ZipFile(good, "w") as zf:
            zf.writestr("ffmpeg-7/bin/ffmpeg.exe", b"exe")
            zf.writestr("ffmpeg-7/README.txt", b"doc")
        dest = base / "out_good"
        inst.safe_extract_zip(good, dest)
        assert (dest / "ffmpeg-7" / "bin" / "ffmpeg.exe").read_bytes() == b"exe"

        evil = base / "evil.zip"
        with zipfile.ZipFile(evil, "w") as zf:
            zf.writestr("../evil.txt", b"bad")
        try:
            inst.safe_extract_zip(evil, base / "out_evil")
            raise AssertionError("zip traversal was not rejected")
        except RuntimeError as e:
            assert "unsafe zip member" in str(e)
        assert not (base / "evil.txt").exists()

        ab = base / "abs.zip"
        with zipfile.ZipFile(ab, "w") as zf:
            zf.writestr("/abs.txt", b"bad")
        try:
            inst.safe_extract_zip(ab, base / "out_abs")
            raise AssertionError("absolute zip member was not rejected")
        except RuntimeError as e:
            assert "unsafe zip member" in str(e)

        sym = base / "sym.zip"
        with zipfile.ZipFile(sym, "w") as zf:
            info = zipfile.ZipInfo("link")
            info.external_attr = (stat.S_IFLNK | 0o777) << 16
            zf.writestr(info, "target")
        try:
            inst.safe_extract_zip(sym, base / "out_sym")
            raise AssertionError("symlink zip member was not rejected")
        except RuntimeError as e:
            assert "symlink" in str(e)

        evil_tar = base / "evil.tar"
        with tarfile.open(evil_tar, "w") as tf:
            info = tarfile.TarInfo("../evil")
            payload = b"bad"
            info.size = len(payload)
            import io

            tf.addfile(info, io.BytesIO(payload))
        out_tar = base / "out_tar"
        out_tar.mkdir()
        with tarfile.open(evil_tar, "r") as tf:
            member = tf.getmembers()[0]
            try:
                inst.safe_extract_tar_member(tf, member, out_tar, "ffmpeg")
                raise AssertionError("tar traversal was not rejected")
            except RuntimeError as e:
                assert "unsafe tar member" in str(e)

        good_tar = base / "good.tar"
        with tarfile.open(good_tar, "w") as tf:
            info = tarfile.TarInfo("ffmpeg-7/ffmpeg")
            payload = b"BINARY"
            info.size = len(payload)
            import io

            tf.addfile(info, io.BytesIO(payload))
        with tarfile.open(good_tar, "r") as tf:
            inst.safe_extract_tar_member(tf, tf.getmembers()[0], out_tar, "ffmpeg")
        assert (out_tar / "ffmpeg").read_bytes() == b"BINARY"


def test_write_espeak_wrapper_quoting() -> None:
    with tempfile.TemporaryDirectory() as td:
        base = Path(td) / "project with space"
        paths = inst.tools_paths(types.SimpleNamespace(project=str(base), tools_dir=".tools"))
        data = paths["espeak"] / "usr/share/espeak-ng-data"
        data.mkdir(parents=True)
        (paths["espeak"] / "usr/lib/x86_64-linux-gnu").mkdir(parents=True)
        exe = paths["espeak"] / "usr/bin/espeak-ng"
        exe.parent.mkdir(parents=True)
        exe.write_text('#!/bin/sh\nprintf "%s" "$ESPEAK_DATA_PATH"\n', encoding="utf-8")
        exe.chmod(0o755)
        wrapper = inst.write_espeak_wrapper(paths)
        text = wrapper.read_text(encoding="utf-8")
        assert shlex.quote(str(data)) in text
        assert shlex.quote(str(exe)) in text
        assert f'export ESPEAK_DATA_PATH="{data}"' not in text
        if os.name != "nt":
            r = subprocess.run([str(wrapper)], capture_output=True, text=True, timeout=10)
            assert r.returncode == 0, r.stderr
            assert r.stdout == str(data)


def test_install_silero_pip_order() -> None:
    calls: list[tuple[list[str], list[str]]] = []
    orig = (inst.pip_install, inst.run, inst.ensure_venv, inst.shutil)
    try:
        def fake_pip(py, packages, extra=None):
            calls.append((list(packages), list(extra or [])))

        def fake_run(cmd, **kwargs):
            if "-o" in cmd:
                out = Path(cmd[cmd.index("-o") + 1])
                out.parent.mkdir(parents=True, exist_ok=True)
                out.write_bytes(b"0" * 2048)
            return types.SimpleNamespace(returncode=0, stdout="", stderr="")

        def fake_copyfile(src, dst):
            Path(dst).parent.mkdir(parents=True, exist_ok=True)
            Path(dst).write_text("# stub\n", encoding="utf-8")

        inst.pip_install = fake_pip
        inst.run = fake_run
        inst.ensure_venv = lambda venv_dir, python_path, force: None
        inst.shutil = types.SimpleNamespace(copyfile=fake_copyfile)
        with tempfile.TemporaryDirectory() as td:
            paths = inst.tools_paths(types.SimpleNamespace(project=td, tools_dir=".tools"))
            inst.install_silero(paths, False)
        assert calls[0] == (["torch"], ["--index-url", inst.TORCH_CPU_INDEX]), calls
        assert calls[1] == (["numpy>=1.26", "omegaconf"], []), calls
        assert len(calls) == 2
    finally:
        inst.pip_install, inst.run, inst.ensure_venv, inst.shutil = orig


def test_silero_pinned_model_and_cache() -> None:
    url, sha = silero.resolve_model("v4_ru")
    assert url == "https://models.silero.ai/models/tts/ru/v4_ru.pt"
    assert url == silero.MODEL_URL and sha == silero.MODEL_SHA256
    assert len(sha) == 64 and all(c in "0123456789abcdef" for c in sha)
    try:
        silero.resolve_model("v3_ru")
        raise AssertionError("unpinned model should be rejected")
    except ValueError:
        pass
    src = (SCRIPTS / "silero_tts.py").read_text(encoding="utf-8")
    assert "trust_repo" not in src
    assert "torch.hub.load(" not in src
    assert "torch.hub.set_dir(str(cache))" in src
    assert 'os.environ["TORCH_HOME"] = str(cache)' in src
    assert "PackageImporter" in src
    with tempfile.TemporaryDirectory() as td:
        f = Path(td) / "m.pt"
        data = b"hello model"
        f.write_bytes(data)
        expected = hashlib.sha256(data).hexdigest()
        assert silero.sha256_file(f) == expected
        # existing file with matching hash is accepted without any network access
        assert silero.ensure_model("https://invalid.example/x.pt", expected, f) == f


def test_ruaccent_script_stdout_is_clean_utf8() -> None:
    with tempfile.TemporaryDirectory() as td:
        moddir = Path(td)
        (moddir / "ruaccent.py").write_text(
            "class RUAccent:\n"
            "    def load(self, model='small', **kw):\n"
            "        print('loading noise')\n"
            "    def process_all(self, text):\n"
            "        print('process noise')\n"
            "        return text.replace('е', 'ё') + '!'\n",
            encoding="utf-8",
        )
        env = os.environ.copy()
        env["PYTHONPATH"] = str(moddir)
        env["RUACCENT_CACHE"] = str(moddir / "cache")
        r = subprocess.run(
            [sys.executable, str(SCRIPTS / "ruaccent_text.py"), "--text", "Привет, елка"],
            capture_output=True,
            env=env,
            timeout=30,
        )
        assert r.returncode == 0, r.stderr.decode("utf-8", "replace")
        out = r.stdout.decode("utf-8")
        assert out == "Привёт, ёлка!\n", repr(out)
        assert "noise" in r.stderr.decode("utf-8", "replace")


def main() -> int:
    tests = [
        test_local_binary_discovery_and_install_ffmpeg,
        test_zip_slip_and_tar_safety,
        test_write_espeak_wrapper_quoting,
        test_install_silero_pip_order,
        test_silero_pinned_model_and_cache,
        test_ruaccent_script_stdout_is_clean_utf8,
    ]
    for fn in tests:
        fn()
        print(f"ok {fn.__name__}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
