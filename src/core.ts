import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PLUGIN_VERSION = "0.2.0";
export const DEFAULT_SILERO_MODEL = "v4_ru";
export const DEFAULT_SILERO_VOICE = "aidar";
export const DEFAULT_TIMEOUT_MS = 120_000;
export const MEME_SAMPLE_RATE = 8000;
export const MEME_OPUS_BITRATE = "12k";
export const MEME_GAIN_DB = 18;

export type MemePresetName = "demon" | "hysteria" | "glitch" | "phone";

export const MEME_PRESET_ALIASES: Record<string, MemePresetName> = {
  demon: "demon",
  "демон": "demon",
  батя: "demon",
  batya: "demon",
  hysteria: "hysteria",
  истерика: "hysteria",
  тараторка: "hysteria",
  taratorka: "hysteria",
  hysteric: "hysteria",
  glitch: "glitch",
  слом: "glitch",
  "слом интонации": "glitch",
  "слом-интонации": "glitch",
  "интонационный слом": "glitch",
  phone: "phone",
  шакал: "phone",
  телефон: "phone",
  shakal: "phone",
  telefon: "phone",
  трубка: "phone",
};

function normalizeMemeAlias(raw: string): string {
  return raw.trim().toLowerCase().replace(/ё/g, "е").replace(/[_]+/g, " ").replace(/\s+/g, " ");
}

/** Recognize a meme preset name/alias (returns undefined for unknown values). */
export function memePresetFromAlias(raw: unknown): MemePresetName | undefined {
  if (typeof raw !== "string") return undefined;
  const key = normalizeMemeAlias(raw);
  if (!key) return undefined;
  return MEME_PRESET_ALIASES[key];
}

export function parseMemePreset(raw: unknown): MemePresetName {
  const preset = memePresetFromAlias(raw);
  if (!preset) {
    throw new Error(
      `Unknown meme preset "${String(raw)}". Available: demon (демон/батя), hysteria (истерика/тараторка), ` +
        "glitch (слом интонации), phone (шакал/телефон)",
    );
  }
  return preset;
}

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
  /** auto (default: Silero) | silero */
  engine?: string;
  /** Silero voice aidar/baya/kseniya/xenia/eugene/random. */
  voice?: string;
  character?: string;
  persona?: string;
  rate?: number;
  speed?: number;
  pitch?: number;
  formant?: string;
  resonance?: number;
  volume?: number;
  /** Treat text as Silero SSML (prosody/break etc.); ruaccent is applied to text nodes only. */
  ssml?: boolean;
  /** Meme mode: true (default preset demon) or preset name/alias: demon|hysteria|glitch|phone; false disables. */
  meme?: string | boolean;
  /** Run text through ruaccent before synthesis: auto (default if installed), on, off. */
  stress?: string | boolean;
  /** Alias for stress. */
  ruaccent?: string | boolean;
}

export interface TtsPluginOptions extends TtsRequest {
  outDir?: string;
  toolsDir?: string;
  /** Meme mode default preset/name (or boolean like meme). */
  memePreset?: string | boolean;
  /** Meme mode toggle/alias for memePreset. */
  memeMode?: string | boolean;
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
  kind: "silero";
  bin: string;
}

export interface ResolvedTtsSettings {
  text: string;
  projectDir: string;
  ttsRoot: string;
  outDir: string;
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
  ssml: boolean;
  memePreset?: MemePresetName;
  /** Silero + output sample rate (48000 normal; 8000 meme). */
  sampleRate: number;
  /** Opus bitrate (32k normal; 12k meme). */
  opusBitrate: string;
  /** Extra meme overload gain in dB (18 meme; undefined normal). */
  memeGainDb?: number;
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
  engine: "silero";
  voice: string;
  character?: string;
  meme?: MemePresetName;
  stress: "ruaccent" | "off";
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
 * sorted for deterministic results, bounded depth. Used to find local ffmpeg builds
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

/** Locate a locally installed ffmpeg binary under <project>/.tools/tts. */
export function discoverLocalBinary(
  ttsRoot: string,
  kind: "ffmpeg",
  win: boolean = process.platform === "win32",
): string | undefined {
  const direct =
    kind === "ffmpeg"
      ? [win ? join(ttsRoot, "ffmpeg", "bin", "ffmpeg.exe") : join(ttsRoot, "ffmpeg", "ffmpeg")]
      : [];
  const directHit = existingFirst(direct);
  if (directHit) return directHit;
  const roots = kind === "ffmpeg" ? [join(ttsRoot, "ffmpeg")] : [];
  const names = kind === "ffmpeg" ? [win ? "ffmpeg.exe" : "ffmpeg"] : [];
  for (const r of roots) {
    const hit = findFileRecursive(r, names);
    if (hit) return hit;
  }
  return undefined;
}

function splitGlitchUnits(text: string): string[] {
  const tokens = splitSsmlTokens(text);
  const units: string[] = [];
  for (const token of tokens) {
    if (token.kind === "markup") {
      units.push(token.value);
    } else {
      for (const word of token.value.split(/\s+/).filter(Boolean)) units.push(word);
    }
  }
  return units;
}

/** Split text into exactly 3 non-empty chunks for glitch: normal, low-slow, high-fast. */
export function splitGlitchText(text: string): [string, string, string] {
  const trimmed = text.trim();
  if (!trimmed) return ["", "", ""];
  const sentences = trimmed.split(/(?<=[.!?…])\s+/).map((x) => x.trim()).filter(Boolean);
  if (sentences.length >= 3) {
    return [sentences[0], sentences.slice(1, -1).join(" "), sentences[sentences.length - 1]];
  }
  const units = splitGlitchUnits(trimmed);
  if (units.length >= 3) {
    const cut1 = Math.max(1, Math.floor(units.length / 3));
    const cut2 = Math.min(units.length - 1, Math.max(cut1 + 1, Math.floor((2 * units.length) / 3)));
    const p1 = units.slice(0, cut1).join(" ").trim();
    const p2 = units.slice(cut1, cut2).join(" ").trim();
    const p3 = units.slice(cut2).join(" ").trim();
    if (p1 && p2 && p3) return [p1, p2, p3];
  }
  const chars = Array.from(trimmed);
  if (chars.length >= 3) {
    const cut1 = Math.max(1, Math.floor(chars.length / 3));
    const cut2 = Math.min(chars.length - 1, Math.max(cut1 + 1, Math.floor((2 * chars.length) / 3)));
    const p1 = chars.slice(0, cut1).join("").trim();
    const p2 = chars.slice(cut1, cut2).join("").trim();
    const p3 = chars.slice(cut2).join("").trim();
    if (p1 && p2 && p3) return [p1, p2, p3];
  }
  return [trimmed, trimmed, trimmed];
}

/** Wrap user text (or inner text of an existing <speak>) into the chosen meme SSML preset. */
export function wrapMemeText(text: string, preset: MemePresetName): string {
  const trimmed = text.trim();
  const m = trimmed.match(/^<speak(?:\s[^>]*)?>([\s\S]*)<\/speak>$/i);
  let inner = m ? m[1].trim() : trimmed;
  if (preset === "glitch") {
    const [a, b, c] = splitGlitchText(inner);
    return (
      `<speak>${a} <prosody pitch="x-low" rate="x-slow">${b}</prosody>` +
      `<break time="400ms"/><prosody pitch="x-high" rate="x-fast">${c}</prosody></speak>`
    );
  }
  if (preset === "demon") {
    return `<speak><prosody pitch="x-low" rate="slow">${inner}</prosody></speak>`;
  }
  if (preset === "hysteria") {
    return `<speak><prosody pitch="x-high" rate="x-fast">${inner}</prosody></speak>`;
  }
  return `<speak>${inner}</speak>`;
}

/** Resolve meme mode from input.meme > options.memeMode/memePreset > env TTS_MEME/TTS_MEME_PRESET > character alias. */
export function resolveMemePreset(
  input: Pick<TtsRequest, "meme"> | undefined,
  options: Pick<TtsPluginOptions, "meme" | "memeMode" | "memePreset"> | undefined,
  env: NodeJS.ProcessEnv,
  characterRaw?: string,
): MemePresetName | undefined {
  const envMeme = typeof env.TTS_MEME === "string" ? env.TTS_MEME.trim() : "";
  const envPreset = typeof env.TTS_MEME_PRESET === "string" ? env.TTS_MEME_PRESET.trim() : "";
  const envOff = ["", "0", "false", "no", "off", "none"].includes(envMeme.toLowerCase());
  const configuredName = firstStr(
    options?.memePreset,
    typeof options?.memeMode === "string" ? options.memeMode : undefined,
    envPreset,
    !envOff && !["1", "true", "yes", "on"].includes(envMeme.toLowerCase()) ? envMeme : undefined,
  );
  const configuredEnabled =
    (typeof options?.memeMode === "boolean" && options.memeMode) ||
    (typeof options?.memePreset === "boolean" && options.memePreset) ||
    (envMeme !== "" && !envOff);

  if (input?.meme !== undefined) {
    if (input.meme === false) return undefined;
    if (input.meme === true) return parseMemePreset(configuredName ?? "demon");
    return parseMemePreset(input.meme);
  }
  if (options?.memeMode !== undefined) {
    if (options.memeMode === false) return undefined;
    if (options.memeMode === true) return parseMemePreset(configuredName ?? "demon");
    return parseMemePreset(options.memeMode);
  }
  if (options?.memePreset !== undefined) {
    if (options.memePreset === false) return undefined;
    if (options.memePreset === true) return parseMemePreset(configuredName ?? "demon");
    return parseMemePreset(options.memePreset);
  }
  if (configuredEnabled) {
    return parseMemePreset(configuredName ?? "demon");
  }
  if (characterRaw) {
    const alias = memePresetFromAlias(characterRaw);
    if (alias) return alias;
  }
  return undefined;
}

export function resolveTtsSettings(
  input: TtsRequest,
  options: TtsPluginOptions,
  projectDir: string,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedTtsSettings {
  let text = String(input?.text ?? "").trim();
  if (!text) throw new Error("text is required");
  const toolsDir = firstStr(options.toolsDir, env.TTS_TOOLS_DIR) ?? ".tools";
  const ttsRoot = defaultTtsRoot(projectDir, toolsDir);
  const installed = loadInstalledPaths(projectDir, toolsDir);

  const characterRaw = firstStr(input.character, input.persona, options.character, env.TTS_CHARACTER);
  const memePreset = resolveMemePreset(input, options, env, characterRaw);
  let characterName: string | undefined;
  let characterKey: string | undefined;
  let preset: TtsCharacterPreset = {};
  if (characterRaw && !memePresetFromAlias(characterRaw)) {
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
  const ssmlFlag = input.ssml !== undefined ? Boolean(input.ssml) : options.ssml === true || env.TTS_SSML === "1";
  const ssml = Boolean(memePreset) || ssmlFlag || /^<speak[\s>]/i.test(text);

  const engineRaw = firstStr(input.engine, options.engine, env.TTS_ENGINE, installed.engine) ?? "auto";
  const engineOpt = engineRaw.toLowerCase().replace(/_/g, "-");
  if (!["auto", "silero"].includes(engineOpt)) {
    throw new Error('engine must be "auto" or "silero"');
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
  // Meme presets default to no ruaccent (author's '+' marks must survive); explicit stress:on still applies.
  if (memePreset && stressMode === "auto") stressMode = "off";

  const outDirRaw = firstStr(options.outDir, env.TTS_OUT_DIR, installed.out_dir) ?? ".tools/tts/out";
  const outDir = resolveProjectPath(projectDir, outDirRaw);
  const win = process.platform === "win32";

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
      input.voice,
      options.voice,
      options.sileroVoice,
      env.TTS_VOICE,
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
  if (engineOpt === "auto" || engineOpt === "silero") {
    if (!existsSync(sileroScript)) {
      configErrors.push(`silero: script not found: ${sileroScript}`);
    } else {
      candidates.push({ kind: "silero", bin: sileroPython });
    }
  }
  if (memePreset) text = wrapMemeText(text, memePreset);
  const sampleRate = memePreset ? MEME_SAMPLE_RATE : 48000;
  const opusBitrate = memePreset ? MEME_OPUS_BITRATE : "32k";
  const memeGainDb = memePreset ? MEME_GAIN_DB : undefined;

  return {
    text,
    projectDir,
    ttsRoot,
    outDir,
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
    ssml,
    memePreset,
    sampleRate,
    opusBitrate,
    memeGainDb,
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
    String(settings.sampleRate),
    "--model",
    settings.sileroModel,
    "--cache-dir",
    settings.sileroCacheDir,
  ];
  if (settings.ssml) args.push("--ssml");
  return args;
}

export function buildFfmpegFilters(
  settings: ResolvedTtsSettings,
  useRubberband: boolean,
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
  if (settings.volume !== undefined && Math.abs(settings.volume - 1) > 1e-9) {
    filters.push(`volume=${Number(settings.volume.toFixed(4))}`);
  }
  if (Math.abs(settings.rate - 1) > 1e-9) {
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
  if (settings.memeGainDb !== undefined) {
    // Meme overload: boost into hard clipping (s16 conversion clips samples > 1.0).
    filters.push(`volume=${settings.memeGainDb}dB`);
    filters.push("aformat=sample_fmts=s16");
  }
  return filters.join(",");
}

export interface SsmlToken {
  kind: "markup" | "text";
  value: string;
}

function findSsmlTagEnd(s: string, start: number): number {
  let quote: string | undefined;
  for (let i = start + 1; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ">") return i;
  }
  return -1;
}

/**
 * Split SSML into markup tokens (tags, comments, CDATA, PI/DOCTYPE) and text nodes.
 * Markup is returned verbatim so attributes/quotes/self-closing tags stay untouched.
 */
export function splitSsmlTokens(ssml: string): SsmlToken[] {
  const tokens: SsmlToken[] = [];
  const pushText = (value: string) => {
    if (value) tokens.push({ kind: "text", value });
  };
  const n = ssml.length;
  let textStart = 0;
  let i = 0;
  while (i < n) {
    if (ssml[i] !== "<") {
      i++;
      continue;
    }
    const rest = ssml.slice(i);
    let markupEnd = -1;
    if (rest.startsWith("<!--")) {
      const end = ssml.indexOf("-->", i + 4);
      markupEnd = end < 0 ? n : end + 3;
    } else if (rest.startsWith("<![CDATA[")) {
      const end = ssml.indexOf("]]>", i + 9);
      markupEnd = end < 0 ? n : end + 3;
    } else if (rest.startsWith("<?") || rest.startsWith("<!")) {
      const end = findSsmlTagEnd(ssml, i);
      markupEnd = end < 0 ? n : end + 1;
    } else if (/^<\/?[A-Za-z_:]/.test(rest)) {
      const end = findSsmlTagEnd(ssml, i);
      markupEnd = end < 0 ? n : end + 1;
    } else {
      // Stray '<' that does not start markup: keep scanning as text.
      i++;
      continue;
    }
    pushText(ssml.slice(textStart, i));
    tokens.push({ kind: "markup", value: ssml.slice(i, markupEnd) });
    i = markupEnd;
    textStart = i;
  }
  pushText(ssml.slice(textStart));
  return tokens;
}

/**
 * Apply an accent function to non-empty text nodes of SSML, leaving tags and attributes untouched.
 * Leading/trailing whitespace of each text node is preserved. Returns { text, changed }.
 */
export async function applySsmlTextNodeAccent(
  ssml: string,
  accent: (text: string) => Promise<string | undefined>,
): Promise<{ text: string; changed: boolean }> {
  const tokens = splitSsmlTokens(ssml);
  const out: string[] = [];
  let changed = false;
  for (const token of tokens) {
    if (token.kind === "markup" || !/[А-Яа-яЁё]/.test(token.value)) {
      out.push(token.value);
      continue;
    }
    const m = token.value.match(/^(\s*)([\s\S]*?)(\s*)$/);
    const lead = m?.[1] ?? "";
    const core = m?.[2] ?? token.value;
    const trail = m?.[3] ?? "";
    if (!core) {
      out.push(token.value);
      continue;
    }
    const accented = await accent(core);
    if (accented !== undefined && accented.length > 0) {
      out.push(lead + accented + trail);
      changed = true;
    } else {
      out.push(token.value);
    }
  }
  return { text: out.join(""), changed };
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
    // For SSML only text nodes are accented; tags/attributes stay verbatim.
    const hasCyrillicText = settings.ssml
      ? splitSsmlTokens(originalText).some((t) => t.kind === "text" && /[А-Яа-яЁё]/.test(t.value))
      : /[А-Яа-яЁё]/.test(originalText);
    if (settings.stressMode !== "off" && hasCyrillicText) {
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
        const runRuaccent = async (chunk: string): Promise<string | undefined> => {
          const rr = await run(
            settings.ruaccentPython,
            [settings.ruaccentScript, "--cache", settings.ruaccentCache],
            chunk,
            settings.timeoutMs,
            deps.signal,
          );
          if (rr.error?.code === "ABORT_ERR" || deps.signal?.aborted) throw abortError();
          if (!rr.error && rr.code === 0 && rr.stdout.trim()) return rr.stdout.trim();
          if (settings.stressMode === "on") {
            const detail = rr.error?.message ?? (rr.stderr.trim() || `exit ${rr.code}`);
            throw new Error(`ruaccent failed: ${detail}`);
          }
          return undefined;
        };
        if (settings.ssml) {
          const accented = await applySsmlTextNodeAccent(originalText, runRuaccent);
          if (accented.changed) {
            accentText = accented.text;
            accentUsed = true;
          }
        } else {
          const out = await runRuaccent(originalText);
          if (out !== undefined) {
            accentText = out;
            accentUsed = true;
          }
        }
      }
    }

    const synthErrors = [...settings.configErrors];
    let synthesizedBy: TtsCandidate | undefined;
    for (const cand of settings.candidates) {
      throwIfAborted();
      try {
        if (existsSync(wavPath)) unlinkSync(wavPath);
      } catch {
        // ignore
      }
      const candText = accentUsed ? accentText : originalText;
      writeFileSync(txtPath, candText, "utf8");
      const args = buildSileroArgs(settings, txtPath, wavPath);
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
        `Local TTS is unavailable (silero): ${synthErrors.join("; ") || "binary not found"}. ` +
          "Run scripts/install_tts.py or set options (sileroPython/sileroScript/ruaccentPython) " +
          "or env TTS_SILERO_* / TTS_RUACCENT_PYTHON.",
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
          settings.opusBitrate,
          "-ar",
          String(settings.sampleRate),
          "-ac",
          "1",
          oggPath,
        ],
        undefined,
        settings.timeoutMs,
        deps.signal,
      );
    let chain = buildFfmpegFilters(settings, true);
    let ff = await runFfmpeg(chain);
    if (ff.error?.code === "ABORT_ERR" || deps.signal?.aborted) throw abortError();
    if ((ff.error || ff.code !== 0) && chain.includes("rubberband=")) {
      chain = buildFfmpegFilters(settings, false);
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

    const stressApplied = accentUsed;
    const stress: SynthesisResult["stress"] = accentUsed ? "ruaccent" : "off";
    const usedVoice = settings.sileroVoice;
    const knobs: string[] = [];
    if (stressApplied) knobs.push("stress=ruaccent");
    if (settings.characterName) knobs.push(`character=${settings.characterName}`);
    if (settings.rate !== 1) knobs.push(`rate=${settings.rate}`);
    if (settings.pitch !== 0) knobs.push(`pitch=${settings.pitch}st`);
    if (settings.formant !== "preserved") knobs.push(`formant=${settings.formant}`);
    if (settings.resonance !== 0) knobs.push(`resonance=${settings.resonance}`);
    if (settings.volume !== undefined && Math.abs(settings.volume - 1) > 1e-9) {
      knobs.push(`volume=${settings.volume}`);
    }
    knobs.push(`silero_model=${settings.sileroModel}`);
    if (settings.memePreset) knobs.push(`meme=${settings.memePreset}`);
    if (settings.ssml) knobs.push("ssml");
    return {
      path: oggPath,
      bytes: statSync(oggPath).size,
      engine: synthesizedBy.kind,
      voice: usedVoice,
      character: settings.characterName,
      ...(settings.memePreset ? { meme: settings.memePreset } : {}),
      stress,
      knobs,
    };
  } finally {
    cleanupTemp();
  }
}
