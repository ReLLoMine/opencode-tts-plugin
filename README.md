# opencode-tts-plugin

OpenCode V2 plugin for **local Russian text-to-speech**: **Silero TTS v4_ru (CPU)** with
**ruaccent** stress/ё preprocessing, native **Silero SSML** support and a separate **meme mode**
(мемные SSML-пресеты + lo-fi 8 kHz overload). Text or SSML → WAV → ffmpeg
(character/intonation + libopus) → **ogg/opus**; the tool returns the path to the generated
`.ogg`. Independent from Telegram. If Silero is unavailable the plugin returns a clear error —
there is no fallback engine.

## Tool

**`tts_synthesize({text, ...})`** (namespace `tts`, returns `.ogg` path):

```jsonc
{
  "text": "Привет! Как дела? Сегодня отличный день.",
  "engine": "auto",              // auto | silero (only Silero is supported)
  "voice": "aidar",              // aidar | baya | kseniya | xenia | eugene | random
  "stress": "auto",              // auto | on | off — ruaccent stress marks '+' and ё (alias: ruaccent)
  "character": "cheerful",       // neutral|cheerful|happy|calm|serious|strict|storyteller|narrator
                                 // + Russian aliases весёлый/радостный/спокойный/строгий/рассказчик
  "rate": 1.0,                   // speed factor 0.25-4 (alias speed); ffmpeg atempo
  "pitch": 0,                    // semitones -24..24 (ffmpeg rubberband; fallback asetrate+atempo)
  "formant": "preserved",        // preserved | shifted (rubberband)
  "resonance": 0,                // EQ at 300 Hz dB -12..12
  "volume": 1.0,                 // 0.1-3 (ffmpeg volume filter)
  "ssml": false,                 // native Silero SSML (auto-detected when text starts with <speak>)
  "meme": false                  // separate meme mode: true (demon) or demon|hysteria|glitch|phone (+ ru aliases)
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

`stress` is `ruaccent` when ruaccent marks were applied to Silero input (for SSML — to
its text nodes), or `off`.

### Volume

`volume` is a multiplier `0.1-3`, applied in ffmpeg via `volume=<factor>` (on top of
`-b:a 32k` libopus output); `volume=1` adds no filter.

### SSML

Silero v4_ru supports SSML natively (`apply_tts(ssml_text=...)`: `<speak>`,
`<prosody rate="slow" pitch="x-low">`, `<break time="200ms"/>` etc.). When `ssml: true`,
or the text starts with `<speak`, the plugin:

- splits SSML into markup and text nodes; with `stress: auto/on`, ruaccent is applied
  **only to non-empty text nodes** (the same `ruaccent_text.py` helper as in plain text
  mode; leading/trailing whitespace of each node is preserved) — tags, attributes, `<break/>`,
  comments/CDATA and nested elements stay byte-for-byte unchanged;
- assembles the SSML back with `+` stress marks / restored `ё` in text nodes and sends it
  to Silero with `--ssml` (`model.apply_tts(ssml_text=...)`); existing `+` marks in SSML
  text are passed through to Silero (it understands them);
- `stress: off` leaves SSML completely unchanged; if ruaccent is unavailable/fails,
  `auto` keeps the original text node (synthesis still succeeds, `stress: off`) and `on`
  returns a clear error — same as for plain text;
- works with `engine: "auto"` and `engine: "silero"`.

Example (with `stress: auto` ruaccent accents the text node → `Я запрещ+аю вам ср+ать.`):

```jsonc
{ "text": "<speak><prosody pitch=\"x-low\" rate=\"slow\">Я запрещаю вам ср+ать.</prosody></speak>" }
```

Default output: `<project>/.tools/tts/out/tts_*.ogg` (relative `outDir` resolves against the
project); temp WAV/TXT are removed. Dependencies live in `<project>/.tools/tts/`.

### Meme mode (мемные пресеты)

Separate from normal settings (`character`/`rate`/`pitch`/`stress`/`ssml`/`ruaccent` keep working
exactly as before when meme mode is off). Enable per call with `meme` (boolean or preset name) or
globally via plugin options `memeMode` / `memePreset` (also env `TTS_MEME` / `TTS_MEME_PRESET`):

```jsonc
{ "text": "Я запрещаю вам ср+ать.", "meme": "demon" }
{ "text": "ТЕКСТ КАПСОМ иииии!", "meme": "истерика", "voice": "baya" }
{ "text": "Привет<break time=\"150ms\"/> мир", "meme": "телефон" }
{ "text": "Первое. Второе! Третье?", "meme": "слом интонации" }
```

| Preset | Aliases | What it does |
|---|---|---|
| `demon` | `демон`, `батя` | `<speak><prosody pitch="x-low" rate="slow">ТЕКСТ</prosody></speak>` |
| `hysteria` | `истерика`, `тараторка` | `<speak><prosody pitch="x-high" rate="x-fast">ТЕКСТ</prosody></speak>` |
| `glitch` | `слом интонации` | splits text into 3 parts: normal → `<prosody pitch="x-low" rate="x-slow">…</prosody>` → `<break time="400ms"/>` → `<prosody pitch="x-high" rate="x-fast">…</prosody>` (3 sentence parts when ≥3 sentences, otherwise word/tag-safe thirds) |
| `phone` | `шакал`, `телефон`, `трубка` | wraps text in `<speak>…</speak>` and applies the lo-fi meme output chain |

- `meme: true` without a name uses `demon` (or the configured `memePreset`/`TTS_MEME_PRESET`);
  `meme: false` disables a globally configured meme mode for that call. Russian aliases work in
  `meme`, `memePreset`, `memeMode`, `TTS_MEME_PRESET` and also as `character`/`persona` aliases
  (`character: "демон"`).
- Text is preserved as-is (no escaping): letter repeats, translit, author's wrong `+` marks and
  inline `<break time="150ms"/>` tags stay inside the generated `<speak>…</speak>`; if input is
  already `<speak>…</speak>`, only its inner text is wrapped (no double `<speak>`). Nested tags
  (e.g. `<prosody>`, `<break>`) are not broken.
- **Stress default:** meme presets use `stress: off` by default so author's `+` marks are not
  overwritten by ruaccent. Explicit `stress: "on"` (or `true`) still runs ruaccent on SSML text
  nodes; `stress: "off"` never runs it.
- **Meme audio chain (all meme presets):** Silero is called with `--sample-rate 8000` (8 kHz mono
  WAV), ffmpeg adds `volume=18dB` overload with hard clipping (`aformat=sample_fmts=s16`), and the
  output is Ogg/Opus at **12 kbps** (`-b:a 12k`, `-ar 8000`, mono) instead of the normal
  48 kHz / 32 kbps. Normal (non-meme) requests stay 48 kHz / 32 kbps with no overload.
  Note: ffprobe/Opus decoders always report a 48 kHz **decode** rate for Opus (Opus spec); the
  8 kHz input rate is stored in `OpusHead` (bytes at offset 12) and the encoder gets the 8 kHz
  Silero WAV with `-ar 8000`; actual average bitrate is confirmed by
  `ffprobe -show_entries format=bit_rate`.

### Russian stress and ё (ruaccent)

Russian TTS often misplaces stress. With `stress: auto` (default) the text is passed through
[ruaccent](https://github.com/Den4ikAI/ruaccent) before synthesis when ruaccent is installed:

- Silero TTS receives accented text directly (`Прив+ет! +Это пров+ерка...`) — Silero honors
  `+` before the stressed vowel (and restored `ё`).
- `stress: on` requires ruaccent (clear error if unavailable); `stress: off` disables it.
- SSML input runs ruaccent on text nodes only (tags/attributes untouched, see above).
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

Requirements: Python ≥ 3.10 (for installer; `venv` with pip), Node.js ≥ 22.7 (OpenCode
plugin/tests; `--experimental-transform-types`), network access for the first install.
**No root required** for the default Silero/ffmpeg install.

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
2. `silero/cache` — Silero TTS model `v4_ru` (downloaded on first verification run from the
   pinned URL `https://models.silero.ai/models/tts/ru/v4_ru.pt` and verified against a pinned
   SHA-256 before loading via `torch.package`; `--cache-dir` is honored even if `TORCH_HOME` is set);
3. `ruaccent/venv` + `ruaccent/cache` — `ruaccent` 2.x and its `small` stress/ё model;
4. `ffmpeg` with `libopus` — uses system `ffmpeg`; if missing on Linux x86_64 downloads a
   static build into `.tools/tts/ffmpeg/` (nested archive layouts are discovered recursively);
5. `tts_paths.json` — resolved paths used by the plugin as defaults;
6. verification: `ruaccent` stress check, Silero synthesis test, ffmpeg libopus check, and
   end-to-end `ruaccent -> Silero -> ffmpeg ogg/opus`. If Silero is missing/broken the check
   fails — there is no fallback TTS engine.

Useful flags: `--project DIR`, `--tools-dir .tools`, `--skip-silero`, `--skip-ruaccent`,
`--skip-ffmpeg`, `--verify-only`, `--no-verify`, `--force`.

### Windows

Requirements: Python 3 (`py -3` or `python`), Node.js ≥ 22.7, PowerShell. No administrator
rights are required for the default path.

```powershell
# in the project directory, e.g. C:\work\Assistant
powershell -ExecutionPolicy Bypass -File C:\path\to\opencode-tts-plugin\install.ps1 --project .
# or directly:
py -3 C:\path\to\opencode-tts-plugin\scripts\install_tts.py --project .
```

Windows notes:

- venv layout: `.tools\tts\silero\venv\Scripts\python.exe`; `.tools\tts\ruaccent\venv\Scripts\python.exe`.
- `torch` CPU wheel is installed in a separate `pip install torch --index-url
  https://download.pytorch.org/whl/cpu` step (Python 3.10–3.13 supported; if your Python has no
  wheel, install Python 3.12/3.13); `numpy>=1.26` and `omegaconf` are then installed from PyPI
  (the PyTorch index is not applied to them).
- `ffmpeg`: if `ffmpeg.exe` is not in `PATH`, downloads the gyan.dev “essentials” zip into
  `.tools\tts\ffmpeg` (zip-slip protected) and detects `ffmpeg.exe` recursively, including
  nested `.tools\tts\ffmpeg\ffmpeg-<version>-essentials_build\bin\ffmpeg.exe` layouts. Both the
  installer and the plugin (`core.ts`) use the same recursive discovery; `ffmpeg_bin` is written
  to `tts_paths.json` even for nested paths.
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
| `engine` | `auto` | `auto` / `silero` (both use Silero v4_ru; no other engine) |
| `voice` | `aidar` | Silero voice `aidar`/`baya`/`kseniya`/`eugene`/`random` (input `voice` > options `voice` > `sileroVoice` > `TTS_VOICE` > `TTS_SILERO_VOICE`) |
| `stress` / `ruaccent` | `auto` | ruaccent stress/ё pass: `auto`, `on`, `off` (for SSML applied to text nodes only; meme presets default to `off`) |
| `meme` | `false` | Meme mode per call: `true` (default `demon`) or preset/alias `demon`/`демон`/`батя`, `hysteria`/`истерика`/`тараторка`, `glitch`/`слом интонации`, `phone`/`шакал`/`телефон`; `false` disables configured meme mode |
| `memePreset` | — | Global meme preset (`demon`/`hysteria`/`glitch`/`phone` + aliases); enables meme mode when set |
| `memeMode` | — | Global meme toggle: `true` (uses `memePreset` or `demon`), preset/alias string, or `false` |
| `character` / `persona` | `neutral` | preset name/alias |
| `rate`/`speed`, `pitch`, `formant`, `resonance`, `volume`, `ssml` | see tool | tool defaults |
| `sileroPython` | `.tools/tts/silero/venv/bin/python` (`Scripts/python.exe` on Windows) | Silero venv interpreter |
| `sileroScript` | `scripts/silero_tts.py` (repo) or installed `.tools/tts/silero/tts_silero.py` | Silero wrapper script |
| `sileroVoice` | `aidar` | Silero voice alias (input `voice` wins); `TTS_SILERO_VOICE` |
| `sileroModel` | `v4_ru` | Silero model id (pinned: `v4_ru`) |
| `sileroCacheDir` | `.tools/tts/silero/cache` | Silero cache dir (`TORCH_HOME` + `torch.hub.set_dir`; `TTS_SILERO_CACHE`) |
| `ruaccentPython` | `.tools/tts/ruaccent/venv/bin/python` | ruaccent venv interpreter (`TTS_RUACCENT_PYTHON`) |
| `ruaccentScript` | `scripts/ruaccent_text.py` (repo) | ruaccent helper |
| `ruaccentCache` | `.tools/tts/ruaccent/cache` | ruaccent model cache (`RUACCENT_CACHE`/`TTS_RUACCENT_CACHE`) |
| `ffmpegBin` | `ffmpeg` or recursively discovered local `.tools/tts/ffmpeg/...` | ffmpeg with libopus |
| `timeoutMs` | `120000` | per-command timeout (ms; must be finite > 0, clamped to ≥ 1000, non-finite falls back to 120000) |

Environment fallbacks (`input > plugin options > env > tts_paths.json > defaults`):
`TTS_TOOLS_DIR`, `TTS_OUT_DIR`, `TTS_ENGINE`, `TTS_VOICE`, `TTS_CHARACTER`, `TTS_FORMANT`,
`TTS_VOLUME`, `TTS_SSML`, `TTS_STRESS` (alias `TTS_RUACCENT`), `TTS_MEME`, `TTS_MEME_PRESET`,
`TTS_SILERO_PYTHON`,
`TTS_SILERO_SCRIPT`, `TTS_SILERO_MODEL`, `TTS_SILERO_VOICE`, `TTS_SILERO_CACHE`,
`TTS_RUACCENT_PYTHON`, `TTS_RUACCENT_SCRIPT`, `TTS_RUACCENT_CACHE`, `TTS_FFMPEG_BIN`.
Legacy aliases `TG_AGENT_SILERO_PYTHON`, `TG_AGENT_SILERO_VOICE`, `TG_AGENT_RUACCENT_PYTHON`,
`TG_AGENT_RUACCENT_CACHE`, `TG_AGENT_FFMPEG_BIN` are still honored after the corresponding
`TTS_*` variable.

## Dependencies

| Dependency | Needed for | Linux | Windows |
|---|---|---|---|
| **OpenCode V2** | plugin host | `opencode` | `opencode.exe` |
| **Node.js ≥ 22.7** + `npm install` | dev/tests, `@opencode/plugin` resolution | nvm/package | nodejs.org |
| **Python ≥ 3.10** | installer + venvs | `python3` | `py -3` / `python` |
| **Silero TTS v4_ru** (torch CPU, numpy, omegaconf) | TTS engine (text + SSML) | `scripts/install_tts.py` → `.tools/tts/silero` | same via `install.ps1` (`Scripts\...`) |
| **ruaccent** | Russian stress marks/ё preprocessing | `scripts/install_tts.py` → `.tools/tts/ruaccent` | same via `install.ps1` |
| **ffmpeg + libopus** | WAV → ogg/opus, pitch/formant/EQ | PATH or static build in `.tools/tts/ffmpeg` | PATH or downloaded essentials zip |

## How it works

1. Resolve settings (tool args > plugin options > env > `.tools/tts/tts_paths.json` >
   defaults); validate ranges; the only engine is Silero v4_ru.
2. Run text through `scripts/ruaccent_text.py` when `stress` is enabled and installed:
   gets `+` stress marks and restored `ё`; output is clean UTF-8 on stdout (library noise goes
   to stderr). For SSML, tokens are split into markup vs text nodes and only non-empty text
   nodes are passed through ruaccent, then tags/attributes are reassembled verbatim.
3. Synthesis: Silero Python wrapper (`silero_tts.py`) receives accented text (or SSML with
   accented text nodes when `--ssml`) and writes WAV via `model.apply_tts(text=...)` /
   `model.apply_tts(ssml_text=...)`. Missing Silero script/interpreter/model is a clear
   `Local TTS is unavailable (silero)` error.
4. ffmpeg: pitch `rubberband=pitch=<2^(st/12)>:formant=preserved|shifted` (fallback
   `aresample/asetrate/atempo`), volume `volume=<factor>`, rate via `atempo`,
   `equalizer=f=300` for resonance, then `-c:a libopus -b:a 32k -ar 48000 -ac 1`.
   For meme presets the text is first wrapped into the preset SSML, Silero uses
   `--sample-rate 8000 --ssml`, and ffmpeg appends `volume=18dB,aformat=sample_fmts=s16` with
   `-b:a 12k -ar 8000 -ac 1`.
5. Always remove temp WAV/TXT in `finally` (and failed `.ogg`); return the `.ogg` path +
   engine/voice/stress/knobs/bytes. Child processes are killed on timeout/abort and the promise
   settles only after the process closes; stdin EPIPE is ignored.

## Repository layout

```
src/core.ts             settings, Silero synthesis, ruaccent stress, SSML, meme presets, ffmpeg filters
src/index.ts           OpenCode plugin: tts_synthesize tool
scripts/silero_tts.py  Silero v4_ru wrapper (CPU, local cache, --ssml)
scripts/ruaccent_text.py ruaccent helper ('+' stress marks + ё)
scripts/install_tts.py cross-platform installer (Silero, ruaccent, ffmpeg, verify)
install.sh / install.ps1 wrappers
test/tts.test.ts       unit + integration tests (cross-platform node fake engines; real ffmpeg skipped if absent)
test/test_installer.py installer/python tests (run via python3 from tts.test.ts)
examples/opencode.jsonc
```

Notes: Silero v4_ru on CPU is noticeably slower than GPU; a short phrase takes ~1–3 s on
this machine. Typical Silero voices: `aidar` (male), `baya`/`kseniya`/`xenia` (female), `eugene`
(male), `random`. `T-One` (T-Bank) is an ASR project, not TTS, and is not part of this plugin.
