# opencode-tts-plugin

OpenCode V2 plugin for **local Russian text-to-speech**: **Silero TTS v4_ru (CPU)** as the
primary engine, with **ruaccent** stress/ё preprocessing, and **espeak-ng/espeak** as a
lightweight fallback. Text → WAV → ffmpeg (character/intonation + libopus) → **ogg/opus**;
the tool returns the path to the generated `.ogg`. Independent from Telegram.

## Tool

**`tts_synthesize({text, ...})`** (namespace `tts`, returns `.ogg` path):

```jsonc
{
  "text": "Привет! Как дела? Сегодня отличный день.",
  "engine": "auto",              // auto | silero | espeak-ng | espeak (auto = silero, fallback espeak)
  "voice": "aidar",              // Silero: aidar | baya | kseniya | eugene | random
                                 // espeak (engine espeak): ru | ru+f3
  "stress": "auto",              // auto | on | off — ruaccent stress marks '+' and ё (alias: ruaccent)
  "character": "cheerful",       // neutral|cheerful|happy|calm|serious|strict|storyteller|narrator
                                 // + Russian aliases весёлый/радостный/спокойный/строгий/рассказчик
  "rate": 1.0,                   // speed factor 0.25-4 (alias speed); Silero via ffmpeg atempo
  "pitch": 0,                    // semitones -24..24 (ffmpeg rubberband; fallback asetrate+atempo)
  "formant": "preserved",        // preserved | shifted (rubberband)
  "resonance": 0,                // EQ at 300 Hz dB -12..12
  "volume": 1.0,                 // 0.1-3
  // espeak fallback only:
  "espeak_pitch": 50,            // -p 0-99
  "espeak_range": 50,            // -P 0-99
  "ssml": false                  // -m (or text starts with <speak>)
}
```

Output example:

```
ogg: /home/u/Assistant/.tools/tts/out/tts_1798495828021_7kjfvx.ogg
engine: silero:aidar
stress: ruaccent
knobs: stress=ruaccent, silero_model=v4_ru
bytes: 23037
```

Default output: `<project>/.tools/tts/out/tts_*.ogg` (relative `outDir` resolves against the
project); temp WAV/TXT are removed. Dependencies live in `<project>/.tools/tts/`.

### Russian stress and ё (ruaccent)

Russian TTS often misplaces stress. With `stress: auto` (default) the text is passed through
[ruaccent](https://github.com/Den4ikAI/ruaccent) before synthesis when ruaccent is installed:

- Silero TTS receives accented text directly (`Прив+ет! +Это пров+ерка...`) — Silero honors
  `+` before the stressed vowel (and restored `ё`).
- `stress: on` requires ruaccent (clear error if unavailable); `stress: off` disables it.
- espeak fallback receives `ё`-restored text with `+` stripped (it has its own intonation
  controls `espeak_pitch`/`espeak_range`/`ssml`).
- ruaccent lives in `.tools/tts/ruaccent/venv` with model `small` cached in
  `.tools/tts/ruaccent/cache` (~143 MB); the installer sets it up automatically.

### Character presets

Explicit options override preset values; `character` and `persona` are aliases.

| Preset | Aliases | Values |
|---|---|---|
| `neutral` | `normal`, `default` | — |
| `cheerful` | `happy`, `joyful`, `весёлый`, `радостный` | rate 1.08, pitch +2 st, resonance +0.5 dB |
| `calm` | `спокойный` | rate 0.92, pitch −1.5 st |
| `serious` | `strict`, `строгий` | rate 0.96, pitch −3 st, resonance +1.5 dB |
| `storyteller` | `narrator`, `рассказчик` | rate 0.9, pitch −1 st, resonance +0.8 dB |

## Install

Requirements: Python ≥ 3.10 (for installer; `venv` with pip), Node.js ≥ 20/24 (OpenCode
plugin/tests), network access for the first install. **No root required** for the default
Silero/espeak/ffmpeg install.

### Linux

```sh
cd /path/to/project          # e.g. ~/Workplace/Assistant
python3 /path/to/opencode-tts-plugin/scripts/install_tts.py --project .
# or:
/path/to/opencode-tts-plugin/install.sh --project ~/Workplace/Assistant
```

What it installs into `<project>/.tools/tts/`:

1. `silero/venv` — Python venv with `torch` (CPU wheels from download.pytorch.org),
   `numpy`, `omegaconf`; wrapper `silero/tts_silero.py`;
2. `silero/cache` — Silero TTS model `v4_ru` (downloaded on first verification run);
3. `ruaccent/venv` + `ruaccent/cache` — `ruaccent` 2.x and its `small` stress/ё model;
4. `espeak/espeak-ng` 1.52 fallback — uses `espeak-ng` from `PATH` if present, otherwise
   downloads Debian packages with `apt-get download` and extracts them with `dpkg-deb -x`
   into `.tools/tts/espeak/`, creating wrapper `.tools/tts/bin/espeak-ng`;
5. `ffmpeg` with `libopus` — uses system `ffmpeg`; if missing on Linux x86_64 downloads a
   static build into `.tools/tts/ffmpeg/`;
6. `tts_paths.json` — resolved paths used by the plugin as defaults;
7. verification: `ruaccent` stress check, Silero synthesis test, espeak-ng check, ffmpeg
   libopus check, and end-to-end `ruaccent -> Silero -> ffmpeg ogg/opus`.

Useful flags: `--project DIR`, `--tools-dir .tools`, `--skip-silero`, `--skip-ruaccent`,
`--skip-espeak`, `--skip-ffmpeg`, `--verify-only`, `--no-verify`, `--force`.

### Windows

Requirements: Python 3 (`py -3` or `python`), Node.js ≥ 20/24, PowerShell. No administrator
rights are required for the default path.

```powershell
# in the project directory, e.g. C:\work\Assistant
powershell -ExecutionPolicy Bypass -File C:\path\to\opencode-tts-plugin\install.ps1 --project .
# or directly:
py -3 C:\path\to\opencode-tts-plugin\scripts\install_tts.py --project .
```

Windows notes:

- venv layout: `.tools\tts\silero\venv\Scripts\python.exe`; `.tools\tts\ruaccent\venv\Scripts\python.exe`.
- `torch` CPU wheel is installed via `--index-url https://download.pytorch.org/whl/cpu`
  (Python 3.10–3.13 supported; if your Python has no wheel, install Python 3.12/3.13).
- `espeak-ng` fallback: checks `espeak-ng.exe` in `PATH` / `.tools\tts`, otherwise downloads
  `espeak-ng.msi` and extracts it administratively without UAC:
  `msiexec /a espeak-ng.msi /qn TARGETDIR=<project>\.tools\tts\espeak`.
- `ffmpeg`: if `ffmpeg.exe` is not in `PATH`, downloads the gyan.dev “essentials” zip into
  `.tools\tts\ffmpeg` and detects `ffmpeg.exe` automatically.
- Keep the project path reasonably short (Windows `MAX_PATH`); `.tools` is created next to
  the project.
- In OpenCode config use forward slashes or relative `.tools/tts/...` paths (they resolve
  against the project directory).
- Silero model download happens on first `install` verification or first synthesis
  (~several hundred MB into `.tools\tts\silero\cache`).

## OpenCode config

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-tts-plugin",
      "options": {
        "outDir": ".tools/tts/out",
        "voice": "aidar",
        "stress": "auto"
      }
    }
  ]
}
```

All other paths default to `.tools/tts/...` (via `tts_paths.json`/auto-detection). Run
`npm install && npm test && npm run typecheck` in the repo for dev checks.

### Plugin options

| Option | Default | Meaning |
|---|---|---|
| `outDir` | `.tools/tts/out` | output directory for `.ogg` (relative to project or absolute) |
| `toolsDir` | `.tools` | project tools root; TTS files live in `<toolsDir>/tts` |
| `engine` | `auto` | `auto` (silero then espeak fallback), `silero`, `espeak-ng`, `espeak` |
| `voice` | `aidar` (Silero) / `ru` (espeak) | Silero voice `aidar`/`baya`/`kseniya`/`eugene`/`random`; espeak voice in `espeakVoice`/input `voice` |
| `stress` / `ruaccent` | `auto` | ruaccent stress/ё pass: `auto`, `on`, `off` |
| `character` / `persona` | `neutral` | preset name/alias |
| `rate`/`speed`, `pitch`, `formant`, `resonance`, `volume`, `espeak_pitch`/`espeakPitch`, `espeak_range`/`espeakRange`, `ssml` | see tool | tool defaults |
| `sileroPython` | `.tools/tts/silero/venv/bin/python` (`Scripts/python.exe` on Windows) | Silero venv interpreter |
| `sileroScript` | `scripts/silero_tts.py` (repo) or installed `.tools/tts/silero/tts_silero.py` | Silero wrapper script |
| `sileroModel` | `v4_ru` | Silero model id |
| `sileroCacheDir` | `.tools/tts/silero/cache` | torch hub / Silero cache |
| `ruaccentPython` | `.tools/tts/ruaccent/venv/bin/python` | ruaccent venv interpreter (`TTS_RUACCENT_PYTHON`) |
| `ruaccentScript` | `scripts/ruaccent_text.py` (repo) | ruaccent helper |
| `ruaccentCache` | `.tools/tts/ruaccent/cache` | ruaccent model cache (`RUACCENT_CACHE`/`TTS_RUACCENT_CACHE`) |
| `espeakBin` | `.tools/tts/bin/espeak-ng` or `PATH` | espeak-ng fallback binary |
| `espeakVoice` | `ru` | espeak voice when engine is espeak |
| `ffmpegBin` | `ffmpeg` (or local `.tools/tts/ffmpeg/...`) | ffmpeg with libopus |
| `timeoutMs` | `120000` | per-command timeout |

Environment fallbacks: `TTS_TOOLS_DIR`, `TTS_OUT_DIR`, `TTS_ENGINE`, `TTS_VOICE`,
`TTS_SILERO_PYTHON`, `TTS_SILERO_SCRIPT`, `TTS_SILERO_MODEL`, `TTS_SILERO_CACHE`,
`TTS_RUACCENT_PYTHON`, `TTS_RUACCENT_SCRIPT`, `TTS_RUACCENT_CACHE`, `TTS_STRESS`,
`TTS_ESPEAK_BIN`, `TTS_ESPEAK_VOICE`, `TTS_FFMPEG_BIN`.

## Dependencies

| Dependency | Needed for | Linux | Windows |
|---|---|---|---|
| **OpenCode V2** | plugin host | `opencode` | `opencode.exe` |
| **Node.js ≥ 20/24** + `npm install` | dev/tests, `@opencode/plugin` resolution | nvm/package | nodejs.org |
| **Python ≥ 3.10** | installer + venvs | `python3` | `py -3` / `python` |
| **Silero TTS v4_ru** (torch CPU, numpy, omegaconf) | primary TTS engine | `scripts/install_tts.py` → `.tools/tts/silero` | same via `install.ps1` (`Scripts\...`) |
| **ruaccent** | Russian stress marks/ё preprocessing | `scripts/install_tts.py` → `.tools/tts/ruaccent` | same via `install.ps1` |
| **espeak-ng** | fallback TTS / SSML | PATH or local `.deb` extraction `.tools/tts/espeak` | PATH or MSI administrative extract |
| **ffmpeg + libopus** | WAV → ogg/opus, pitch/formant/EQ | PATH or static build in `.tools/tts/ffmpeg` | PATH or downloaded essentials zip |

## How it works

1. Resolve settings (tool args > plugin options > env > `.tools/tts/tts_paths.json` >
   defaults); validate ranges; `auto` chooses Silero then espeak fallback.
2. Run text through `scripts/ruaccent_text.py` (if `stress` enabled and installed): gets
   `+` stress marks and restored `ё`.
3. Synthesis: Silero Python wrapper (`silero_tts.py`) receives accented text and writes WAV;
   espeak fallback gets `ё`-restored text with `+` stripped (`-v`, `-f`, `-w`, `-s`, `-p`,
   `-P`, `-a`, `-m`).
4. ffmpeg: pitch `rubberband=pitch=<2^(st/12)>:formant=preserved|shifted` (fallback
   `aresample/asetrate/atempo`), rate via `atempo` for Silero, `equalizer=f=300` for
   resonance, then `-c:a libopus -b:a 32k -ar 48000 -ac 1`.
5. Remove temp WAV/TXT; return the `.ogg` path + engine/voice/stress/knobs/bytes.

## Repository layout

```
src/core.ts             settings, Silero/espeak synthesis, ruaccent stress, ffmpeg filters
src/index.ts           OpenCode plugin: tts_synthesize tool
scripts/silero_tts.py  Silero v4_ru wrapper (CPU, local cache)
scripts/ruaccent_text.py ruaccent helper ('+' stress marks + ё)
scripts/install_tts.py cross-platform installer (Silero, ruaccent, espeak-ng, ffmpeg, verify)
install.sh / install.ps1 wrappers
test/tts.test.ts       unit + integration tests (fake engines + real ffmpeg)
examples/opencode.jsonc
```

Notes: Silero v4_ru on CPU is noticeably slower than GPU; a short phrase takes ~1–3 s on
this machine. Typical Silero voices: `aidar` (male), `baya`/`kseniya` (female), `eugene`
(male), `random`. `T-One` (T-Bank) is an ASR project, not TTS, and is not part of this plugin.
