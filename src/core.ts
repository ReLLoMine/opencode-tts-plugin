import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PLUGIN_VERSION = "0.2.0";
export const DEFAULT_SILERO_MODEL = "v4_ru";
export const DEFAULT_SILERO_VOICE = "aidar";
export const DEFAULT_ESPEAK_VOICE = "ru";
export const DEFAULT_TIMEOUT_MS = 120_000;

export type TtsFormantMode = "preserved" | "shifted";

export interface TtsCharacterPreset {
  rate?: number;
  pitch?: number;
  formant?: TtsFormantMode;
  resonance?: number;
}

export const TTS_CHARACTER_PRESETS: Record<string, TtsCharacterPreset> = {
  neutral: {},
  cheerful: { rate: 1.08, pitch: 2, formant: "preserved", resonance: 0.5 },
  calm: { rate: 0.92, pitch: -1.5, formant: "preserved" },
  serious: { rate: 0.96, pitch: -3, formant: "preserved", resonance: 1.5 },
  storyteller: { rate: 0.9, pitch: -1, formant: "preserved", resonance: 0.8 },
};

export const TTS_CHARACTER_ALIASES: Record<string, string> = {
  neutral: "neutral",
  normal: "neutral",
  default: "neutral",
  cheerful: "cheerful",
  happy: "cheerful",
  joyful: "cheerful",
  "весёлый": "cheerful",
  "радостный": "cheerful",
  calm: "calm",
  "спокойный": "calm",
  serious: "serious",
  strict: "serious",
  "строгий": "serious",
  storyteller: "storyteller",
  narrator: "storyteller",
  "рассказчик": "storyteller",
};

export interface TtsRequest {
  text?: string;
  /** auto (default: silero then espeak fallback) | silero | espeak-ng | espeak */
  engine?: string;
  /** Silero voice aidar/baya/kseniya/eugene/random, or espeak voice ru/ru+f3. */
  voice?: string;
  character?: string;
  persona?: string;
  rate?: number;
  speed?: number;
  pitch?: number;
  formant?: string;
  resonance?: number;
  volume?: number;
  espeak_pitch?: number;
  espeakPitch?: number;
  espeak_range?: number;
  espeakRange?: number;
  ssml?: boolean;
  /** Run text through ruaccent before synthesis: auto (default if installed), on, off. */
  stress?: string | boolean;
  /** Alias for stress. */
  ruaccent?: string | boolean;
}

export interface TtsPluginOptions extends TtsRequest {
  outDir?: string;
  toolsDir?: string;
  espeakBin?: string;
  espeakVoice?: string;
  ffmpegBin?: string;
  timeoutMs?: number;
  ruaccentPython?: string;
  ruaccentScript?: string;
  ruaccentCache?: string;
  sileroPython?: string;
  sileroScript?: string;
  sileroModel?: string;
  sileroVoice?: string;
  sileroCacheDir?: string;
}

export interface InstalledPaths {
  engine?: string;
  espeak_bin?: string;
  ffmpeg_bin?: string;
  out_dir?: string;
  ruaccent_python?: string;
  ruaccent_cache?: string;
  silero_python?: string;
  silero_script?: string;
  silero_model?: string;
  silero_cache?: string;
}

export interface TtsCandidate {
  kind: "silero" | "espeak";
  bin: string;
}

export interface ResolvedTtsSettings {
  text: string;
  projectDir: string;
  ttsRoot: string;
  outDir: string;
  espeakBins: string[];
  ffmpegBin: string;
  timeoutMs: number;
  engineOpt: string;
  stressMode: "auto" | "on" | "off";
  ruaccentPython: string;
  ruaccentScript: string;
  ruaccentCache: string;
  sileroPython: string;
  sileroScript: string;
  sileroModel: string;
  sileroVoice: string;
  sileroCacheDir: string;
  espeakVoice: string;
  espeakSpeed: number;
  espeakPitch?: number;
  espeakRange?: number;
  ssml: boolean;
  characterName?: string;
  characterKey?: string;
  rate: number;
  pitch: number;
  formant: TtsFormantMode;
  resonance: number;
  volume?: number;
  candidates: TtsCandidate[];
  configErrors: string[];
}

export interface SpawnResult {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: NodeJS.ErrnoException;
}

export interface SynthesisResult {
  path: string;
  bytes: number;
  engine: "silero" | "espeak";
  voice: string;
  character?: string;
  stress: "ruaccent" | "ruaccent_yo" | "off";
  knobs: string[];
}

export function isAbsoluteProjectPath(p: string): boolean {
  const expanded = p.startsWith("~/") ? join(homedir(), p.slice(2)) : p === "~" ? homedir() : p;
  return isAbsolute(expanded) || /^[A-Za-z]:[\\/]/.test(expanded) || expanded.startsWith("\\\\");
}

export function resolveProjectPath(projectDir: string, p: string): string {
  const expanded = p.startsWith("~/") ? join(homedir(), p.slice(2)) : p === "~" ? homedir() : p;
  return isAbsolute(expanded) || /^[A-Za-z]:[\\/]/.test(expanded) || expanded.startsWith("\\\\")
    ? expanded
    : resolve(projectDir, expanded);
}

export function defaultTtsRoot(projectDir: string, toolsDir = ".tools"): string {
  return join(resolveProjectPath(projectDir, toolsDir), "tts");
}

export function loadInstalledPaths(projectDir: string, toolsDir = ".tools"): InstalledPaths {
  const file = join(defaultTtsRoot(projectDir, toolsDir), "tts_paths.json");
  if (!existsSync(file)) return {};
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return raw as InstalledPaths;
  } catch {
    return {};
  }
}

function firstStr(...vals: unknown[]): string | undefined {
  for (const v of vals) if (typeof v === "string" && v.trim()) return v.trim();
  return undefined;
}

function firstNum(...vals: unknown[]): number | undefined {
  for (const v of vals) {
    if (typeof v === "number") {
      if (Number.isFinite(v)) return v;
      continue;
    }
    if (typeof v !== "string") continue;
    const s = v.trim();
    if (!s) continue;
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function validateRange(name: string, v: number, min: number, max: number): number {
  if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${name} must be between ${min} and ${max}`);
  return v;
}

function resolveBin(projectDir: string, raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const v = raw.trim();
  if (!v) return undefined;
  return v.includes("/") || v.includes("\\") || v.startsWith("~") || v.startsWith(".") || /^[A-Za-z]:/.test(v)
    ? resolveProjectPath(projectDir, v)
    : v;
}

function existingFirst(list: Array<string | undefined>): string | undefined {
  for (const p of list) if (p && existsSync(p)) return p;
  return undefined;
}

/**
 * Breadth-first recursive lookup of a file name inside root. Skips symlinks (no loops),
 * sorted for deterministic results, bounded depth. Used to find local ffmpeg/espeak builds
 * extracted into nested archive directories (e.g. Windows gyan zip ffmpeg-<ver>/bin/ffmpeg.exe).
 */
export function findFileRecursive(
  root: string,
  names: string[],
  maxDepth = 8,
): string | undefined {
  if (!root || !existsSync(root)) return undefined;
  const wanted = new Set(names);
  let queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const next: Array<{ dir: string; depth: number }> = [];
    for (const { dir, depth } of queue) {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of entries) {
        if (ent.isSymbolicLink()) continue;
        const full = join(dir, ent.name);
        if (ent.isFile() && wanted.has(ent.name)) return full;
        if (ent.isDirectory() && depth < maxDepth) next.push({ dir: full, depth: depth + 1 });
      }
    }
    queue = next;
  }
  return undefined;
}

/** Locate a locally installed ffmpeg/espeak binary under <project>/.tools/tts. */
export function discoverLocalBinary(
  ttsRoot: string,
  kind: "ffmpeg" | "espeak",
  win: boolean = process.platform === "win32",
): string | undefined {
  const direct =
    kind === "ffmpeg"
      ? [win ? join(ttsRoot, "ffmpeg", "bin", "ffmpeg.exe") : join(ttsRoot, "ffmpeg", "ffmpeg")]
      : [
          win ? join(ttsRoot, "bin", "espeak-ng.exe") : join(ttsRoot, "bin", "espeak-ng"),
          win ? join(ttsRoot, "espeak", "espeak-ng.exe") : join(ttsRoot, "espeak", "usr", "bin", "espeak-ng"),
          join(ttsRoot, "espeak", "espeak-ng.exe"),
        ];
  const directHit = existingFirst(direct);
  if (directHit) return directHit;
  const roots = kind === "ffmpeg" ? [join(ttsRoot, "ffmpeg")] : [join(ttsRoot, "bin"), join(ttsRoot, "espeak")];
  const names = kind === "ffmpeg" ? [win ? "ffmpeg.exe" : "ffmpeg"] : [win ? "espeak-ng.exe" : "espeak-ng"];
  for (const r of roots) {
    const hit = findFileRecursive(r, names);
    if (hit) return hit;
  }
  return undefined;
}

export function resolveTtsSettings(
  input: TtsRequest,
  options: TtsPluginOptions,
  projectDir: string,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedTtsSettings {
  const text = String(input?.text ?? "").trim();
  if (!text) throw new Error("text is required");
  const toolsDir = firstStr(options.toolsDir, env.TTS_TOOLS_DIR) ?? ".tools";
  const ttsRoot = defaultTtsRoot(projectDir, toolsDir);
  const installed = loadInstalledPaths(projectDir, toolsDir);

  const characterRaw = firstStr(input.character, input.persona, options.character, env.TTS_CHARACTER);
  let characterName: string | undefined;
  let characterKey: string | undefined;
  let preset: TtsCharacterPreset = {};
  if (characterRaw) {
    const norm = characterRaw.toLowerCase();
    const key = TTS_CHARACTER_ALIASES[norm] ?? (TTS_CHARACTER_PRESETS[norm] ? norm : undefined);
    if (!key) {
      throw new Error(
        `Unknown voice character "${characterRaw}". Available: ${Object.keys(TTS_CHARACTER_PRESETS).join(", ")} ` +
          "(aliases: happy/joyful, strict, narrator, весёлый, спокойный, строгий, рассказчик).",
      );
    }
    characterKey = key;
    characterName = key;
    preset = TTS_CHARACTER_PRESETS[key] ?? {};
  }
  const pickNum = (inVal: unknown, optVal: unknown, presetVal: number | undefined): number | undefined =>
    firstNum(inVal, optVal, presetVal);
  const rate = validateRange(
    "rate/speed",
    pickNum(firstNum(input.rate, input.speed), firstNum(options.rate, options.speed), preset.rate) ?? 1,
    0.25,
    4,
  );
  const pitch = validateRange("pitch", pickNum(input.pitch, options.pitch, preset.pitch) ?? 0, -24, 24);
  const formantRaw = firstStr(input.formant, options.formant, env.TTS_FORMANT, preset.formant) ?? "preserved";
  if (formantRaw !== "preserved" && formantRaw !== "shifted") throw new Error('formant must be "preserved" or "shifted"');
  const formant: TtsFormantMode = formantRaw;
  const resonance = validateRange("resonance", pickNum(input.resonance, options.resonance, preset.resonance) ?? 0, -12, 12);
  const volumeRaw = firstNum(input.volume, options.volume, env.TTS_VOLUME);
  const volume = volumeRaw === undefined ? undefined : validateRange("volume", volumeRaw, 0.1, 3);
  const espeakPitchRaw = firstNum(
    input.espeak_pitch,
    input.espeakPitch,
    options.espeak_pitch,
    options.espeakPitch,
    env.TTS_ESPEAK_PITCH,
  );
  const espeakPitch =
    espeakPitchRaw === undefined ? undefined : Math.round(validateRange("espeak_pitch", espeakPitchRaw, 0, 99));
  const espeakRangeRaw = firstNum(
    input.espeak_range,
    input.espeakRange,
    options.espeak_range,
    options.espeakRange,
    env.TTS_ESPEAK_RANGE,
  );
  const espeakRange =
    espeakRangeRaw === undefined ? undefined : Math.round(validateRange("espeak_range", espeakRangeRaw, 0, 99));
  const ssmlFlag = input.ssml !== undefined ? Boolean(input.ssml) : options.ssml === true || env.TTS_SSML === "1";
  const ssml = ssmlFlag || /^<speak[\s>]/i.test(text);

  const engineRaw = firstStr(input.engine, options.engine, env.TTS_ENGINE, installed.engine) ?? "auto";
  const engineOpt = engineRaw.toLowerCase().replace(/_/g, "-").replace(/^espeakng$/, "espeak-ng");
  if (!["auto", "silero", "espeak-ng", "espeak"].includes(engineOpt)) {
    throw new Error('engine must be "auto", "silero", "espeak-ng" or "espeak"');
  }
  if (ssml && engineOpt === "silero") {
    throw new Error(
      "SSML is not supported by Silero: use engine espeak-ng/espeak (or auto), or disable ssml for Silero synthesis",
    );
  }
  const rawStress =
    input.stress ?? input.ruaccent ?? options.stress ?? options.ruaccent ?? env.TTS_STRESS ?? env.TTS_RUACCENT ?? "auto";
  let stressMode: "auto" | "on" | "off";
  if (typeof rawStress === "boolean") stressMode = rawStress ? "on" : "off";
  else {
    const v = String(rawStress).trim().toLowerCase();
    if (["on", "true", "yes", "1", "force"].includes(v)) stressMode = "on";
    else if (["off", "false", "no", "0", "none"].includes(v)) stressMode = "off";
    else if (["auto", ""].includes(v)) stressMode = "auto";
    else throw new Error('stress/ruaccent must be "auto", "on" or "off"');
  }
  // SSML markup must pass through untouched; ruaccent would corrupt tags and stress marks.
  if (ssml) stressMode = "off";

  const outDirRaw = firstStr(options.outDir, env.TTS_OUT_DIR, installed.out_dir) ?? ".tools/tts/out";
  const outDir = resolveProjectPath(projectDir, outDirRaw);
  const win = process.platform === "win32";
  const espeakExplicit = engineOpt === "espeak" || engineOpt === "espeak-ng";

  const localSileroPython = existingFirst([
    win ? join(ttsRoot, "silero", "venv", "Scripts", "python.exe") : join(ttsRoot, "silero", "venv", "bin", "python"),
  ]);
  const sileroPython = resolveBin(
    projectDir,
    firstStr(
      options.sileroPython,
      env.TTS_SILERO_PYTHON,
      env.TG_AGENT_SILERO_PYTHON,
      installed.silero_python,
      localSileroPython,
      win ? "python" : "python3",
    ),
  )!;
  const sileroScript = resolveProjectPath(
    projectDir,
    firstStr(
      options.sileroScript,
      env.TTS_SILERO_SCRIPT,
      installed.silero_script,
      fileURLToPath(new URL("../scripts/silero_tts.py", import.meta.url)),
    )!,
  );
  const sileroModel = firstStr(options.sileroModel, env.TTS_SILERO_MODEL, installed.silero_model, DEFAULT_SILERO_MODEL)!;
  const sileroVoice =
    firstStr(
      espeakExplicit ? undefined : input.voice,
      espeakExplicit ? undefined : options.voice,
      options.sileroVoice,
      espeakExplicit ? undefined : env.TTS_VOICE,
      env.TTS_SILERO_VOICE,
      env.TG_AGENT_SILERO_VOICE,
    ) ?? DEFAULT_SILERO_VOICE;
  const sileroCacheDir = resolveProjectPath(
    projectDir,
    firstStr(options.sileroCacheDir, env.TTS_SILERO_CACHE, installed.silero_cache) ?? join(ttsRoot, "silero", "cache"),
  );

  const localRuaccentPython = existingFirst([
    win ? join(ttsRoot, "ruaccent", "venv", "Scripts", "python.exe") : join(ttsRoot, "ruaccent", "venv", "bin", "python"),
  ]);
  const ruaccentPython = resolveBin(
    projectDir,
    firstStr(
      options.ruaccentPython,
      env.TTS_RUACCENT_PYTHON,
      env.TG_AGENT_RUACCENT_PYTHON,
      installed.ruaccent_python,
      localRuaccentPython,
      win ? "python" : "python3",
    ),
  )!;
  const ruaccentScript = resolveProjectPath(
    projectDir,
    firstStr(
      options.ruaccentScript,
      env.TTS_RUACCENT_SCRIPT,
      fileURLToPath(new URL("../scripts/ruaccent_text.py", import.meta.url)),
    )!,
  );
  const ruaccentCacheRaw = firstStr(
    options.ruaccentCache,
    env.TTS_RUACCENT_CACHE,
    env.TG_AGENT_RUACCENT_CACHE,
    installed.ruaccent_cache,
  );
  const ruaccentCache = resolveProjectPath(projectDir, ruaccentCacheRaw ?? join(ttsRoot, "ruaccent", "cache"));

  const localEspeak = discoverLocalBinary(ttsRoot, "espeak", win);
  const espeakConfiguredRaw = firstStr(
    options.espeakBin,
    env.TTS_ESPEAK_BIN,
    env.TG_AGENT_ESPEAK_BIN,
    installed.espeak_bin,
    localEspeak,
  );
  const espeakConfigured = resolveBin(projectDir, espeakConfiguredRaw);
  const espeakCommands = win ? ["espeak-ng.exe", "espeak-ng"] : ["espeak-ng", "espeak"];
  const espeakBins: string[] = [];
  if (espeakConfigured) espeakBins.push(espeakConfigured);
  for (const c of espeakCommands) if (!espeakBins.includes(c)) espeakBins.push(c);
  const espeakVoice = firstStr(
    espeakExplicit ? input.voice : undefined,
    options.espeakVoice,
    espeakExplicit ? options.voice : undefined,
    env.TTS_ESPEAK_VOICE,
    espeakExplicit ? env.TTS_VOICE : undefined,
  ) ?? DEFAULT_ESPEAK_VOICE;

  const localFfmpeg = discoverLocalBinary(ttsRoot, "ffmpeg", win);
  const ffmpegBin =
    resolveBin(
      projectDir,
      firstStr(options.ffmpegBin, env.TTS_FFMPEG_BIN, env.TG_AGENT_FFMPEG_BIN, installed.ffmpeg_bin, localFfmpeg) ??
        "ffmpeg",
    ) ?? "ffmpeg";

  const timeoutRaw = Number(options.timeoutMs);
  const timeoutMs =
    Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.max(1000, timeoutRaw) : DEFAULT_TIMEOUT_MS;
  const candidates: TtsCandidate[] = [];
  const configErrors: string[] = [];
  if (!ssml && (engineOpt === "auto" || engineOpt === "silero")) {
    if (!existsSync(sileroScript)) {
      configErrors.push(`silero: script not found: ${sileroScript}`);
    } else {
      candidates.push({ kind: "silero", bin: sileroPython });
    }
  }
  if (engineOpt === "auto" || engineOpt === "espeak-ng" || engineOpt === "espeak") {
    const list = espeakBins;
    for (const bin of list) {
      if (bin && !candidates.some((c) => c.kind === "espeak" && c.bin === bin)) {
        candidates.push({ kind: "espeak", bin });
      }
    }
  }
  const espeakSpeed = Math.round(Math.min(450, Math.max(80, 175 * rate)));

  return {
    text,
    projectDir,
    ttsRoot,
    outDir,
    espeakBins,
    ffmpegBin,
    timeoutMs,
    engineOpt,
    stressMode,
    ruaccentPython,
    ruaccentScript,
    ruaccentCache,
    sileroPython,
    sileroScript,
    sileroModel,
    sileroVoice,
    sileroCacheDir,
    espeakVoice,
    espeakSpeed,
    espeakPitch,
    espeakRange,
    ssml,
    characterName,
    characterKey,
    rate,
    pitch,
    formant,
    resonance,
    volume,
    candidates,
    configErrors,
  };
}

export function buildEspeakArgs(settings: ResolvedTtsSettings, txtPath: string, wavPath: string): string[] {
  const args = ["-v", settings.espeakVoice, "-f", txtPath, "-w", wavPath, "-s", String(settings.espeakSpeed)];
  if (settings.espeakPitch !== undefined) args.push("-p", String(settings.espeakPitch));
  if (settings.espeakRange !== undefined) args.push("-P", String(settings.espeakRange));
  if (settings.volume !== undefined) {
    // espeak amplitude is 0-200 natively; map volume 0.1-3 to 10-300 and clamp at 300.
    args.push("-a", String(Math.round(Math.min(300, Math.max(0, settings.volume * 100)))));
  }
  if (settings.ssml) args.push("-m");
  return args;
}

export function buildSileroArgs(settings: ResolvedTtsSettings, txtPath: string, wavPath: string): string[] {
  const args = [
    settings.sileroScript,
    "-p",
    settings.sileroVoice,
    "-i",
    txtPath,
    "-o",
    wavPath,
    "--sample-rate",
    "48000",
    "--model",
    settings.sileroModel,
    "--cache-dir",
    settings.sileroCacheDir,
  ];
  return args;
}

export function buildFfmpegFilters(
  settings: ResolvedTtsSettings,
  useRubberband: boolean,
  engine?: string,
): string {
  const filters: string[] = [];
  if (Math.abs(settings.pitch) > 1e-9) {
    const factor = 2 ** (settings.pitch / 12);
    if (useRubberband) {
      filters.push(`rubberband=pitch=${factor.toFixed(6)}:formant=${settings.formant}`);
    } else {
      filters.push(
        `aresample=44100,asetrate=${(44100 * factor).toFixed(3)},aresample=44100,atempo=${(1 / factor).toFixed(6)}`,
      );
    }
  }
  if (engine === "silero" && settings.volume !== undefined && Math.abs(settings.volume - 1) > 1e-9) {
    filters.push(`volume=${Number(settings.volume.toFixed(4))}`);
  }
  if (engine === "silero" && Math.abs(settings.rate - 1) > 1e-9) {
    const atempoChain = (rate: number): string[] => {
      const out: string[] = [];
      let left = rate;
      while (left > 2) {
        out.push("atempo=2");
        left /= 2;
      }
      while (left < 0.5) {
        out.push("atempo=0.5");
        left /= 0.5;
      }
      out.push(`atempo=${left.toFixed(6)}`);
      return out;
    };
    filters.push(...atempoChain(settings.rate));
  }
  if (Math.abs(settings.resonance) > 1e-9) {
    filters.push(`equalizer=f=300:t=q:w=1.2:g=${settings.resonance}`);
  }
  return filters.join(",");
}

export function spawnCapture(
  bin: string,
  args: string[],
  stdinText?: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<SpawnResult> {
  return new Promise((resolvePromise) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    let child: ReturnType<typeof spawn> | undefined;
    let pendingError: NodeJS.ErrnoException | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const errWithCode = (message: string, code: string) =>
      Object.assign(new Error(message), { code }) as NodeJS.ErrnoException;
    const finish = (res: SpawnResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
      resolvePromise(res);
    };
    // Timeout/abort: kill the child and settle only when it actually closes (or errors),
    // never resolving while the killed process may still be writing output/temp files.
    const terminate = (error: NodeJS.ErrnoException) => {
      if (settled || pendingError) return;
      pendingError = error;
      if (timer) clearTimeout(timer);
      if (!child) {
        finish({ code: null, stdout, stderr, error });
        return;
      }
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore: close/error event will still settle the promise
      }
    };
    const onAbort = () => terminate(errWithCode("aborted", "ABORT_ERR"));
    if (signal?.aborted) {
      finish({ code: null, stdout, stderr, error: errWithCode("aborted", "ABORT_ERR") });
      return;
    }
    signal?.addEventListener?.("abort", onAbort, { once: true });
    try {
      child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      finish({ code: null, stdout, stderr, error: e as NodeJS.ErrnoException });
      return;
    }
    child.on("error", (e) => {
      finish({ code: null, stdout, stderr, error: (pendingError ?? e) as NodeJS.ErrnoException });
    });
    child.stdout?.on("data", (d) => (stdout += d.toString()));
    child.stderr?.on("data", (d) => (stderr += d.toString()));
    child.on("close", (code) => {
      if (pendingError) finish({ code: null, stdout, stderr, error: pendingError });
      else finish({ code, stdout, stderr });
    });
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => terminate(errWithCode("timeout", "ETIMEDOUT")), timeoutMs);
      timer.unref?.();
    }
    const stdin = child.stdin;
    if (stdin) {
      // Child may exit before reading stdin -> EPIPE; ignore it instead of crashing.
      stdin.on("error", () => undefined);
      try {
        if (stdinText !== undefined) stdin.end(stdinText);
        else stdin.end();
      } catch {
        // ignore synchronous stream errors
      }
    }
  });
}

export interface SynthesizeDeps {
  spawnCapture?: typeof spawnCapture;
  signal?: AbortSignal;
}

export function abortError(): NodeJS.ErrnoException {
  return Object.assign(new Error("aborted"), { name: "AbortError", code: "ABORT_ERR" }) as NodeJS.ErrnoException;
}

export async function synthesizeSpeech(
  input: TtsRequest,
  options: TtsPluginOptions = {},
  projectDir: string = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
  deps: SynthesizeDeps = {},
): Promise<SynthesisResult> {
  const settings = resolveTtsSettings(input, options, projectDir, env);
  const run = deps.spawnCapture ?? spawnCapture;
  mkdirSync(settings.outDir, { recursive: true });
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const txtPath = join(settings.outDir, `tts_${stamp}.txt`);
  const wavPath = join(settings.outDir, `tts_${stamp}.wav`);
  const oggPath = join(settings.outDir, `tts_${stamp}.ogg`);
  const cleanupTemp = () => {
    for (const p of [txtPath, wavPath]) {
      try {
        if (existsSync(p)) unlinkSync(p);
      } catch {
        // ignore
      }
    }
  };
  const throwIfAborted = () => {
    if (deps.signal?.aborted) throw abortError();
  };
  const originalText = settings.text;
  let accentText = originalText;
  let accentUsed = false;

  try {
    throwIfAborted();
    // Optional ruaccent pass: '+' before stressed vowel and restored ё.
    // SSML must pass through untouched (ruaccent would corrupt tags/marks).
    if (!settings.ssml && settings.stressMode !== "off" && /[А-Яа-яЁё]/.test(originalText)) {
      const ruOk = existsSync(settings.ruaccentPython) && existsSync(settings.ruaccentScript);
      if (!ruOk) {
        if (settings.stressMode === "on") {
          throw new Error(
            `Stress analysis (ruaccent) is required but unavailable: python="${settings.ruaccentPython}", ` +
              `script="${settings.ruaccentScript}". Run scripts/install_tts.py or set ruaccentPython/ruaccentScript ` +
              "(TTS_RUACCENT_PYTHON).",
          );
        }
      } else {
        const rr = await run(
          settings.ruaccentPython,
          [settings.ruaccentScript, "--cache", settings.ruaccentCache],
          originalText,
          settings.timeoutMs,
          deps.signal,
        );
        if (rr.error?.code === "ABORT_ERR" || deps.signal?.aborted) throw abortError();
        if (!rr.error && rr.code === 0 && rr.stdout.trim()) {
          accentText = rr.stdout.trim();
          accentUsed = true;
        } else if (settings.stressMode === "on") {
          const detail = rr.error?.message ?? (rr.stderr.trim() || `exit ${rr.code}`);
          throw new Error(`ruaccent failed: ${detail}`);
        }
      }
    }

    const candidateTextFor = (cand: TtsCandidate): string => {
      if (cand.kind === "silero") return accentUsed ? accentText : originalText;
      return accentUsed ? accentText.replace(/\+/g, "") : originalText;
    };

    const synthErrors = [...settings.configErrors];
    let synthesizedBy: TtsCandidate | undefined;
    for (const cand of settings.candidates) {
      throwIfAborted();
      try {
        if (existsSync(wavPath)) unlinkSync(wavPath);
      } catch {
        // ignore
      }
      const candText = candidateTextFor(cand);
      writeFileSync(txtPath, candText, "utf8");
      const args =
        cand.kind === "silero"
          ? buildSileroArgs(settings, txtPath, wavPath)
          : buildEspeakArgs(settings, txtPath, wavPath);
      const r = await run(cand.bin, args, undefined, settings.timeoutMs, deps.signal);
      if (r.error?.code === "ABORT_ERR" || deps.signal?.aborted) throw abortError();
      const enoent = r.error && (r.error as any).code === "ENOENT";
      if (enoent) {
        synthErrors.push(`${cand.bin}: not found`);
        continue;
      }
      if (r.error || r.code !== 0 || !existsSync(wavPath) || statSync(wavPath).size === 0) {
        synthErrors.push(`${cand.bin}: ${r.error?.message ?? (r.stderr.trim() || `exit ${r.code}`)}`);
        continue;
      }
      synthesizedBy = cand;
      break;
    }
    if (!synthesizedBy) {
      throw new Error(
        `Local TTS is unavailable (silero/espeak-ng/espeak): ${synthErrors.join("; ") || "binary not found"}. ` +
          "Run scripts/install_tts.py or set options (sileroPython/sileroScript/espeakBin/ruaccentPython) " +
          "or env TTS_SILERO_* / TTS_ESPEAK_BIN / TTS_RUACCENT_PYTHON.",
      );
    }

    const runFfmpeg = (chain: string) =>
      run(
        settings.ffmpegBin,
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-i",
          wavPath,
          ...(chain ? ["-af", chain] : []),
          "-c:a",
          "libopus",
          "-b:a",
          "32k",
          "-ar",
          "48000",
          "-ac",
          "1",
          oggPath,
        ],
        undefined,
        settings.timeoutMs,
        deps.signal,
      );
    let chain = buildFfmpegFilters(settings, true, synthesizedBy.kind);
    let ff = await runFfmpeg(chain);
    if (ff.error?.code === "ABORT_ERR" || deps.signal?.aborted) throw abortError();
    if ((ff.error || ff.code !== 0) && chain.includes("rubberband=")) {
      chain = buildFfmpegFilters(settings, false, synthesizedBy.kind);
      ff = await runFfmpeg(chain);
      if (ff.error?.code === "ABORT_ERR" || deps.signal?.aborted) throw abortError();
    }
    if (ff.error || ff.code !== 0 || !existsSync(oggPath) || statSync(oggPath).size === 0) {
      try {
        if (existsSync(oggPath)) unlinkSync(oggPath);
      } catch {
        // ignore
      }
      const detail = ff.error?.message ?? (ff.stderr.trim() || `ffmpeg exit ${ff.code}`);
      throw new Error(`TTS: ffmpeg failed to convert voice to ogg/opus: ${detail}`);
    }

    const stressApplied = accentUsed && synthesizedBy.kind === "silero";
    const stress: SynthesisResult["stress"] = accentUsed
      ? synthesizedBy.kind === "silero"
        ? "ruaccent"
        : "ruaccent_yo"
      : "off";
    const usedVoice = synthesizedBy.kind === "silero" ? settings.sileroVoice : settings.espeakVoice;
    const knobs: string[] = [];
    if (stressApplied) knobs.push("stress=ruaccent");
    if (accentUsed && synthesizedBy.kind === "espeak") knobs.push("ruaccent_yo=true");
    if (settings.characterName) knobs.push(`character=${settings.characterName}`);
    if (settings.rate !== 1) knobs.push(`rate=${settings.rate}`);
    if (settings.pitch !== 0) knobs.push(`pitch=${settings.pitch}st`);
    if (settings.formant !== "preserved") knobs.push(`formant=${settings.formant}`);
    if (settings.resonance !== 0) knobs.push(`resonance=${settings.resonance}`);
    if (settings.volume !== undefined && Math.abs(settings.volume - 1) > 1e-9) {
      knobs.push(`volume=${settings.volume}`);
    }
    if (synthesizedBy.kind === "silero") {
      knobs.push(`silero_model=${settings.sileroModel}`);
    } else {
      knobs.push(`espeak_speed=${settings.espeakSpeed}`);
      if (settings.espeakPitch !== undefined) knobs.push(`espeak_pitch=${settings.espeakPitch}`);
      if (settings.espeakRange !== undefined) knobs.push(`espeak_range=${settings.espeakRange}`);
      if (settings.ssml) knobs.push("ssml");
    }
    return {
      path: oggPath,
      bytes: statSync(oggPath).size,
      engine: synthesizedBy.kind,
      voice: usedVoice,
      character: settings.characterName,
      stress,
      knobs,
    };
  } finally {
    cleanupTemp();
  }
}
