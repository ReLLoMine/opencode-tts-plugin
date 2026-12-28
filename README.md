# opencode-tts-plugin

OpenCode V2 plugin for **local text-to-speech synthesis**: text → WAV (piper or
espeak-ng fallback) → ffmpeg (pitch/formant/resonance + libopus) → **ogg/opus**, returning
the path to the generated `.ogg`. Completely independent from Telegram.

Extracted from [opencode-tg-agent](https://github.com/ReLLoMine/opencode-tg-agent): the
Telegram agent no longer bundles a TTS hook — it calls this plugin (or sends the returned
`.ogg` via `telegram_send_file({path, voice: true})`).

## Tool

**`tts_synthesize({text, ...})`** (namespace `tts`):

```jsonc
{
  "text": "Привет! Как дела?",
  "engine": "auto",              // auto | piper | espeak-ng | espeak | rhvoice | silero
  "voice": "irina",              // piper alias irina/denis/natasha/dmitri/ruslan (or .onnx path),
                                 // espeak voice ru / ru+f3, RHVoice elena/irina/tatiana/aleksandr/anna,
                                 // or Silero aidar/baya/kseniya/eugene/random
  "stress": "auto",              // auto | on | off (ruaccent: ё + stress marks; see below)
  "character": "cheerful",       // preset: neutral|cheerful|happy|calm|serious|strict|storyteller|narrator
                                 // + Russian aliases весёлый/радостный/спокойный/строгий/рассказчик
  "rate": 1.1,                   // speed factor 0.25-4 (alias speed)
  "pitch": 2,                    // semitones -24..24 (ffmpeg rubberband; fallback asetrate+atempo)
  "formant": "preserved",        // preserved | shifted (rubberband)
  "resonance": 1.5,              // EQ at 300 Hz dB -12..12
  "length_scale": 1.0,           // piper 0.25-4 (effective = length_scale/rate)
  "noise_scale": 0.5,            // piper 0-2
  "noise_w": 0.33,               // piper 0-2
  "sentence_silence": 0.25,      // piper seconds 0-5
  "speaker": 0,                  // piper multi-speaker id
  "volume": 1.0,                 // 0.1-3
  "espeak_pitch": 50,            // espeak -p 0-99
  "espeak_range": 50,            // espeak -P 0-99
  "ssml": true                   // espeak -m (or text starts with <speak>)
}
```

Output (example):

```
ogg: /home/u/Assistant/.tools/tts/out/tts_1798494357150_y0pte1.ogg
engine: piper:ru_RU-irina-medium
knobs: character=cheerful, rate=1.08, pitch=2st, length_scale=0.926, noise_scale=0.65, noise_w=0.45, sentence_silence=0.25
bytes: 14799
```

Default output: `<project>/.tools/tts/out/` (relative `outDir` resolves against the project);
temp WAV/TXT are deleted, the final `.ogg` remains. Models/binaries live under
`<project>/.tools/tts/` (`.tools/` is gitignored; nothing heavy is vendored).

### Character presets

Explicit options override preset values; `character` and `persona` are aliases.

| Preset | Aliases | Values |
|---|---|---|
| `neutral` | `normal`, `default` | — |
| `cheerful` | `happy`, `joyful`, `весёлый`, `радостный` | rate 1.08, pitch +2 st, noise_scale 0.65, noise_w 0.45, sentence_silence 0.25 |
| `calm` | `спокойный` | rate 0.92, pitch −1.5 st, noise_scale 0.4, noise_w 0.25, sentence_silence 0.4 |
| `serious` | `strict`, `строгий` | rate 0.96, pitch −3 st, noise_scale 0.35, noise_w 0.2, resonance +1.5 dB, sentence_silence 0.3 |
| `storyteller` | `narrator`, `рассказчик` | rate 0.9, pitch −1 st, noise_scale 0.6, noise_w 0.4, resonance +0.8 dB, sentence_silence 0.55 |

## Install (Linux, rootless)

Requirements: Python ≥ 3.10, Node.js ≥ 20/24 (for OpenCode plugin/tests), network access
for first install.

```sh
cd /path/to/project          # e.g. ~/Workplace/Assistant
python3 /path/to/opencode-tts-plugin/scripts/install_tts.py --project .
# or:
/path/to/opencode-tts-plugin/install.sh --project ~/Workplace/Assistant
```

The installer (stdlib Python, no root) does:

1. creates `<project>/.tools/tts/venv` and installs `piper-tts` into it;
2. downloads Russian piper voices `ru_RU-{irina,denis,natasha,dmitri,ruslan}-medium.onnx`
   (+ `.onnx.json`) from `rhasspy/piper-voices` into `.tools/tts/models/`;
3. creates `.tools/tts/ruaccent/venv` with `ruaccent` (stress + ё restorer), warms model
   `small` into `.tools/tts/ruaccent/cache` (~143 MB) and verifies stress marks;
4. installs `espeak-ng` fallback without root:
   - if `espeak-ng` is in `PATH`, uses it;
   - on Debian/Ubuntu downloads `espeak-ng`, `libespeak-ng1`, `libpcaudio0`, `libsonic0`,
     `espeak-ng-data` via `apt-get download` and extracts with `dpkg-deb -x` into
     `.tools/tts/espeak/`, creating wrapper `.tools/tts/bin/espeak-ng`;
   - otherwise prints manual instructions;
5. ensures `ffmpeg` with `libopus` in `PATH`; if missing, on Linux x86_64 downloads a static
   build into `.tools/tts/ffmpeg/` (other platforms use package manager / `ffmpegBin`);
6. writes `.tools/tts/tts_paths.json` (used by the plugin as default paths, including
   `ruaccent_python`/`ruaccent_cache`);
7. verifies: runs piper/espeak/ruaccent on test phrases, converts to ogg/opus with ffmpeg,
   checks sizes and reports `verification: OK`.

Useful installer flags: `--project DIR`, `--tools-dir .tools`, `--voices irina,denis`,
`--skip-piper`, `--skip-models`, `--skip-espeak`, `--skip-ffmpeg`, `--skip-ruaccent`,
`--verify-only`, `--no-verify`, `--force`. Re-running is safe/idempotent.

> Optional extras (RHVoice, Silero TTS) are not installed by default — they are heavier and
> not required for the piper/espeak pipeline. They are supported as engines `rhvoice` and
> `silero` if installed into `.tools/tts/`:
>
> - **RHVoice** (Linux, no root): download/extract `rhvoice`, `librhvoice-core10`,
>   `librhvoice-audio2`, `rhvoice-russian` via `apt-get download` + `dpkg-deb -x` into
>   `.tools/tts/rhvoice`; create a wrapper `.tools/tts/bin/rhvoice-test` using
>   `bwrap --dev-bind / / --tmpfs /usr/share --ro-bind .../usr/share/RHVoice /usr/share/RHVoice
>   --tmpfs /etc --ro-bind .../etc/RHVoice /etc/RHVoice env LD_LIBRARY_PATH=... RHVoice-test`.
>   Voices: `elena`, `irina`, `tatiana`, `aleksandr`, `anna`, etc.
> - **Silero TTS v4_ru** (CPU): `python3 -m venv .tools/tts/silero/venv`, install `torch`
>   from `https://download.pytorch.org/whl/cpu` + `numpy` + `omegaconf`; first run downloads
>   `v4_ru` into `.tools/tts/silero/cache` (set `TORCH_HOME`); script is
>   `scripts/silero_tts.py`. Voices: `aidar`, `baya`, `kseniya`, `eugene`, `random`.

## Install (Windows)

Requirements: Python 3 (`py -3` or `python`), Node.js ≥ 20/24, PowerShell. No administrator
rights are required for the default piper/ffmpeg path.

```powershell
# in the project directory, e.g. C:\work\Assistant
powershell -ExecutionPolicy Bypass -File C:\path\to\opencode-tts-plugin\install.ps1 --project .
# or directly:
py -3 C:\path\to\opencode-tts-plugin\scripts\install_tts.py --project .
```

Windows notes:

- venv layout is `.tools\tts\venv\Scripts\python.exe` / `piper.exe`; the plugin resolves
  these paths automatically (`Scripts\piper.exe`).
- `espeak-ng`: the installer checks `espeak-ng.exe` in `PATH` / `.tools\tts`, otherwise
  downloads `espeak-ng.msi` and extracts it administratively with
  `msiexec /a ... TARGETDIR=...` into `.tools\tts\espeak` (no UAC required); the executable
  path is written to `tts_paths.json`. Alternatively install eSpeak NG manually from
  https://github.com/espeak-ng/espeak-ng/releases and set `espeakBin` / `TTS_ESPEAK_BIN`.
- `ffmpeg`: if `ffmpeg.exe` is not in `PATH`, the installer downloads the gyan.dev
  “essentials” zip into `.tools\tts\ffmpeg` and detects `ffmpeg.exe` automatically.
- `piper-tts` wheels need a matching CPython version (3.10–3.13); if pip cannot find a
  wheel for your Python, install Python 3.12/3.13 or use WSL2 with the Linux instructions.
- Long paths: keep the project path reasonably short (Windows `MAX_PATH`); `.tools` is
  created next to the project.
- Model downloads are ~61 MB per voice; the default is 5 voices (~305 MB). Use
  `--voices irina` for a minimal install.
- In OpenCode config use Windows paths or forward slashes; relative `.tools/tts/...` paths
  work and resolve against the project directory.
- `bwrap`/RHVoice local extraction is Linux-specific; on Windows install RHVoice from its
  official installer if needed.

## OpenCode config

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-tts-plugin",
      "options": {
        "outDir": ".tools/tts/out",
        "modelsDir": ".tools/tts/models",
        "piperBin": ".tools/tts/venv/bin/piper",
        "espeakBin": ".tools/tts/bin/espeak-ng",
        "voice": "irina"
      }
    }
  ]
}
```

Run `npm install && npm test && npm run typecheck` in the repo for dev checks.

### Plugin options

| Option | Default | Meaning |
|---|---|---|
| `outDir` | `.tools/tts/out` | output directory for `.ogg` (relative to project or absolute) |
| `toolsDir` | `.tools` | project tools root; TTS files live in `<toolsDir>/tts` |
| `modelsDir` | `.tools/tts/models` | piper `.onnx` models directory |
| `piperBin` | `.tools/tts/venv/bin/piper` (`Scripts/piper.exe` on Windows) or `piper` | piper binary |
| `piperModel` | — | explicit `.onnx` model path (overrides `voice` when no model dir match) |
| `espeakBin` | `.tools/tts/bin/espeak-ng` or `espeak-ng` in PATH | espeak-ng fallback binary |
| `ffmpegBin` | `ffmpeg` (or local `.tools/tts/ffmpeg/...`) | ffmpeg binary with libopus |
| `ruaccentPython` / `ruaccentScript` / `ruaccentCache` | `.tools/tts/ruaccent/venv/bin/python`, `scripts/ruaccent_text.py`, `.tools/tts/ruaccent/cache` | ruaccent stress pipeline (or env `TTS_RUACCENT_PYTHON`/`TTS_RUACCENT_CACHE`) |
| `piperPython` / `piperAccentScript` | piper venv python, `scripts/piper_accent.py` | piper phoneme stress rewrite (from ruaccent output) |
| `rhvoiceBin` | `.tools/tts/bin/rhvoice-test` | optional RHVoice CLI (`-p profile -i txt -o wav`; env `TTS_RHVVOICE_BIN`) |
| `sileroPython` / `sileroScript` / `sileroModel` / `sileroCacheDir` | `.tools/tts/silero/venv/bin/python`, `scripts/silero_tts.py`, `v4_ru`, `.tools/tts/silero/cache` | optional Silero TTS (env `TTS_SILERO_*`) |
| `timeoutMs` | `60000` | per-command timeout |
| `stress` / `ruaccent` | `auto` | ruaccent stress/ё pass: `auto` (if installed), `on`, `off` |
| `engine`, `voice`, `character`, `speaker`, `rate`, `speed`, `pitch`, `formant`, `resonance`, `length_scale`/`lengthScale`, `noise_scale`/`noiseScale`, `noise_w`/`noiseW`, `sentence_silence`/`sentenceSilence`, `volume`, `espeak_pitch`/`espeakPitch`, `espeak_range`/`espeakRange`, `ssml` | see tool | default values for calls (tool args override) |

Environment fallbacks (if not set in config): `TTS_TOOLS_DIR`, `TTS_OUT_DIR`,
`TTS_PIPER_MODELS_DIR`, `TTS_PIPER_BIN`, `TTS_PIPER_MODEL`, `TTS_ESPEAK_BIN`,
`TTS_FFMPEG_BIN`, `TTS_ENGINE`, `TTS_VOICE`, `TTS_CHARACTER`, `TTS_BIN` (explicit single
binary override), `TTS_VOICE`, plus legacy `TG_AGENT_PIPER_*` / `TG_AGENT_ESPEAK_BIN` /
`TG_AGENT_TTS_BIN` for existing installations. `TTS_PIPER_MODEL` is the full `.onnx` path.

## Dependencies

| Dependency | Needed for | Linux | Windows |
|---|---|---|---|
| **OpenCode V2** | plugin host | `opencode` | `opencode.exe` |
| **Node.js ≥ 20/24** + `npm install` | dev/tests, `@opencode/plugin` resolution | nvm/package | nodejs.org |
| **Python ≥ 3.10** | installer + `piper-tts` venv | `python3` | `py -3` / `python` |
| **piper-tts + ru model** | primary neural TTS | `scripts/install_tts.py` → `.tools/tts/venv` + `.tools/tts/models` | same via `install.ps1` (`Scripts\...`) |
| **espeak-ng** | fallback TTS, SSML/intonation | PATH or local `.deb` extraction `.tools/tts/bin/espeak-ng` | PATH or MSI administrative extract into `.tools/tts/espeak` |
| **ffmpeg + libopus** | WAV → ogg/opus, pitch/formant/EQ | PATH or static build in `.tools/tts/ffmpeg` | PATH or downloaded essentials zip in `.tools/tts/ffmpeg` |
| **ruaccent** | Russian stress marks + ё before TTS | `scripts/install_tts.py` → `.tools/tts/ruaccent/venv` + cache (~143 MB) | same via `install.ps1` |
| **RHVoice / Silero (optional)** | extra voices/engines (`engine: rhvoice|silero`) | see Optional extras above (`.tools/tts/rhvoice`, `.tools/tts/silero`) | install RHVoice/Silero separately |

## Russian stress and ё (ruaccent)

Russian TTS often misplaces stress; the pipeline can run text through
[ruaccent](https://github.com/Den4ikAI/ruaccent) before synthesis. The option is
`stress` (alias `ruaccent`): `auto` (default — use ruaccent if installed; silently skip
otherwise), `on` (require ruaccent, clear error if missing), `off` (disable). Only Russian
text (`[А-Яа-яЁё]`) is touched; the option also works from `options.stress` /
`options.ruaccent` and env `TTS_STRESS` / `TTS_RUACCENT`.

- **Silero**: gets accented text directly (`Прив+ет! +Это пров+ерка...`) — Silero supports
  `+` before the stressed vowel natively.
- **RHVoice**: gets accented text directly — RHVoice's Russian `stress_marker` understands
  `+` before the vowel (verified: `З+амок` vs `Зам+ок` produce different audio).
- **Piper**: espeak-ng phonemizer treats literal `+` as the word «плюс», so accented text is
  converted by `scripts/piper_accent.py` (piper venv) to piper `[[raw phonemes]]` blocks
  with the IPA stress mark `ˈ` relocated to the ruaccent-selected vowel; piper then speaks
  the corrected stress. Result reports `stress=ruaccent` and `piper_phonemes=true`.
- **espeak-ng**: gets accented text with `+` stripped (ё restoration still applies; native
  espeak intonation controls `-p`/`-P`/SSML are available separately).
- Cache: `.tools/tts/ruaccent/cache` (`RUACCENT_CACHE`/`--cache`); model `small` (~143 MB)
  in `.tools/tts/ruaccent/venv`; install with `scripts/install_tts.py` or manually
  `python3 -m venv .tools/tts/ruaccent/venv && .tools/tts/ruaccent/venv/bin/pip install ruaccent`.

## How it works

1. Resolve settings (tool args > plugin options > env > `.tools/tts/tts_paths.json` >
   defaults); validate ranges; resolve piper model by voice alias/path or default
   `irina`; choose engine candidates (`auto`: piper, then espeak fallback).
2. Synthesize WAV: piper (`--model`, `--output_file`, `--length_scale`, `--noise_scale`,
   `--noise_w`, `--sentence_silence`, `--speaker`, `--volume`; text via stdin) or espeak-ng
   (`-v`, `-f`, `-w`, `-s`, `-p`, `-P`, `-a`, `-m` for SSML).
3. ffmpeg: `-af` chain if needed — `rubberband=pitch=<2^(st/12)>:formant=preserved|shifted`
   (fallback `aresample=44100,asetrate=...,aresample=44100,atempo=...`), plus
   `equalizer=f=300:t=q:w=1.2:g=<resonance>`; then `-c:a libopus -b:a 32k -ar 48000 -ac 1`.
4. Clean temp `.wav`/`.txt`; return the `.ogg` path + engine/voice/knobs/bytes.

Engine notes: piper does not have native pitch/formant; pitch/formant/resonance are
ffmpeg post-processing. espeak intonation works via `-p`/`-P`, speed via `-s`, and SSML
`<prosody rate="slow" pitch="+30%">…</prosody>` / `<break time="500ms"/>` via `-m`
(`ssml: true` or text starting with `<speak>`). Text punctuation (`!`, `?`, `—`, `...`)
affects piper sentence splitting/silence and espeak intonation.

## Repository layout

```
src/core.ts            synthesis logic: settings, voices/models, args, ffmpeg filters, spawn
src/index.ts           OpenCode plugin: tts_synthesize tool
scripts/install_tts.py cross-platform rootless installer (venv, models, espeak-ng, ffmpeg, verify)
install.sh             Linux/macOS wrapper
install.ps1            Windows PowerShell wrapper
test/tts.test.ts       unit + integration tests (fake engines + real ffmpeg)
examples/opencode.jsonc
```
