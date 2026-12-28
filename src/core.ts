import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type TtsFormantMode = "preserved" | "shifted";

export interface TtsCharacterPreset {
  rate?: number;
  pitch?: number;
  formant?: TtsFormantMode;
  resonance?: number;
  noise_scale?: number;
  noise_w?: number;
  sentence_silence?: number;
}

export const TTS_CHARACTER_PRESETS: Record<string, TtsCharacterPreset> = {
  neutral: {},
  cheerful: {
    rate: 1.08,
    pitch: 2,
    formant: "preserved",
    noise_scale: 0.65,
    noise_w: 0.45,
    sentence_silence: 0.25,
  },
  calm: {
    rate: 0.92,
    pitch: -1.5,
    formant: "preserved",
    noise_scale: 0.4,
    noise_w: 0.25,
    sentence_silence: 0.4,
  },
  serious: {
    rate: 0.96,
    pitch: -3,
    formant: "preserved",
    noise_scale: 0.35,
    noise_w: 0.2,
    resonance: 1.5,
    sentence_silence: 0.3,
  },
  storyteller: {
    rate: 0.9,
    pitch: -1,
    formant: "preserved",
    noise_scale: 0.6,
    noise_w: 0.4,
    resonance: 0.8,
    sentence_silence: 0.55,
  },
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
  engine?: string;
  voice?: string;
  character?: string;
  persona?: string;
  speaker?: number;
  rate?: number;
  speed?: number;
  pitch?: number;
  formant?: string;
  resonance?: number;
  length_scale?: number;
  lengthScale?: number;
  noise_scale?: number;
  noiseScale?: number;
  noise_w?: number;
  noiseW?: number;
  sentence_silence?: number;
  sentenceSilence?: number;
  volume?: number;
  espeak_pitch?: number;
  espeakPitch?: number;
  espeak_range?: number;
  espeakRange?: number;
  ssml?: boolean;
  /** Run text through ruaccent before synthesis: auto (default, if installed), on, off. */
  stress?: string | boolean;
  /** Alias for stress. */
  ruaccent?: string | boolean;
}

export interface TtsPluginOptions extends TtsRequest {
  outDir?: string;
  toolsDir?: string;
  modelsDir?: string;
  piperBin?: string;
  piperModel?: string;
  espeakBin?: string;
  ffmpegBin?: string;
  timeoutMs?: number;
  ruaccentPython?: string;
  ruaccentScript?: string;
  ruaccentCache?: string;
  piperPython?: string;
  piperAccentScript?: string;
  rhvoiceBin?: string;
  rhvoiceVoice?: string;
  sileroPython?: string;
  sileroScript?: string;
  sileroModel?: string;
  sileroVoice?: string;
  sileroCacheDir?: string;
}

export interface InstalledPaths {
  engine?: string;
  piper_bin?: string;
  piper_model?: string;
  models_dir?: string;
  espeak_bin?: string;
  ffmpeg_bin?: string;
  out_dir?: string;
  ruaccent_python?: string;
  ruaccent_cache?: string;
  rhvoice_bin?: string;
  silero_python?: string;
  silero_script?: string;
  silero_cache?: string;
}

export interface TtsCandidate {
  kind: "piper" | "espeak" | "rhvoice" | "silero";
  bin: string;
  model?: string;
}

export interface ResolvedTtsSettings {
  text: string;
  projectDir: string;
  ttsRoot: string;
  outDir: string;
  modelsDir: string;
  piperBin: string;
  espeakBins: string[];
  ffmpegBin: string;
  timeoutMs: number;
  engineOpt: string;
  stressMode: "auto" | "on" | "off";
  ruaccentPython: string;
  ruaccentScript: string;
  ruaccentCache: string;
  piperPython: string;
  piperAccentScript: string;
  rhvoiceBin: string;
  rhvoiceVoice: string;
  sileroPython: string;
  sileroScript: string;
  sileroModel: string;
  sileroVoice: string;
  sileroCacheDir: string;
  characterName?: string;
  characterKey?: string;
  rate: number;
  pitch: number;
  formant: TtsFormantMode;
  resonance: number;
  lengthScaleRaw?: number;
  baseLengthScale: number;
  effectiveLengthScale: number;
  noiseScale?: number;
  noiseW?: number;
  sentenceSilence?: number;
  volume?: number;
  speaker?: number;
  espeakVoice: string;
  espeakSpeed: number;
  espeakPitch?: number;
  espeakRange?: number;
  ssml: boolean;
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
  engine: "piper" | "espeak" | "rhvoice" | "silero";
  voice: string;
  character?: string;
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
    if (v === undefined || v === null || v === "") continue;
    const n = Number(v);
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

export function resolvePiperModel(
  voiceReq: string | undefined,
  modelsDir: string | undefined,
  explicitModel: string | undefined,
  projectDir: string,
): { model?: string; error?: string } {
  const tryOnnx = (p: string): string | undefined => {
    if (existsSync(p) && !p.endsWith(".json")) return p;
    if (existsSync(`${p}.onnx`)) return `${p}.onnx`;
    return undefined;
  };
  if (
    voiceReq &&
    (voiceReq.includes("/") || voiceReq.includes("\\") || voiceReq.startsWith("~") || /\.onnx$/i.test(voiceReq))
  ) {
    const p = resolveProjectPath(projectDir, voiceReq);
    if (existsSync(p)) return { model: p };
    return { error: `voice model "${voiceReq}" not found: ${p}` };
  }
  let files: string[] = [];
  if (modelsDir && existsSync(modelsDir)) {
    files = readdirSync(modelsDir)
      .filter((f) => f.toLowerCase().endsWith(".onnx"))
      .sort();
  }
  const prettyNames = files.map((f) =>
    f.replace(/^ru_RU-/i, "").replace(/-medium\.onnx$/i, "").replace(/\.onnx$/i, ""),
  );
  if (voiceReq) {
    if (files.length > 0) {
      const q = voiceReq.toLowerCase();
      const cleanQ = q.replace(/^ru_ru-/i, "").replace(/-medium(\.onnx)?$/i, "");
      const hit =
        files.find((f) => f.toLowerCase() === `${q}.onnx` || f.toLowerCase() === q) ??
        files.find((f) => f.toLowerCase().includes(cleanQ));
      if (hit) return { model: join(modelsDir!, hit) };
      return { error: `voice "${voiceReq}" not found in ${modelsDir}. Available: ${prettyNames.join(", ")}` };
    }
    if (explicitModel) {
      const p = resolveProjectPath(projectDir, explicitModel);
      if (existsSync(p)) return { model: p };
    }
    return { error: `model for voice "${voiceReq}" not found (set modelsDir or piperModel)` };
  }
  if (explicitModel) {
    const p = resolveProjectPath(projectDir, explicitModel);
    const found = tryOnnx(p);
    if (found) return { model: found };
    return { error: `piper model not found: ${p}` };
  }
  if (files.length > 0) {
    const preferred = files.find((f) => /irina/i.test(f)) ?? files[0];
    return { model: join(modelsDir!, preferred) };
  }
  return {
    error:
      "piper model is not configured (options.modelsDir/piperModel or TTS_PIPER_MODEL / TTS_PIPER_MODELS_DIR)",
  };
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
  const rate = validateRange("rate/speed", pickNum(firstNum(input.rate, input.speed), firstNum(options.rate, options.speed), preset.rate) ?? 1, 0.25, 4);
  const pitch = validateRange("pitch", pickNum(input.pitch, options.pitch, preset.pitch) ?? 0, -24, 24);
  const formantRaw =
    firstStr(input.formant, options.formant, env.TTS_FORMANT, preset.formant) ?? "preserved";
  if (formantRaw !== "preserved" && formantRaw !== "shifted") throw new Error('formant must be "preserved" or "shifted"');
  const formant: TtsFormantMode = formantRaw;
  const resonance = validateRange("resonance", pickNum(input.resonance, options.resonance, preset.resonance) ?? 0, -12, 12);
  const lengthScaleRaw = firstNum(
    input.length_scale,
    input.lengthScale,
    options.length_scale,
    options.lengthScale,
    env.TTS_LENGTH_SCALE,
  );
  const baseLengthScale = validateRange("length_scale", lengthScaleRaw ?? 1, 0.25, 4);
  const effectiveLengthScale = baseLengthScale / rate;
  if (effectiveLengthScale < 0.2 || effectiveLengthScale > 5) {
    throw new Error("effective length_scale (length_scale/rate) must be between 0.2 and 5");
  }
  const noiseScaleRaw = firstNum(
    input.noise_scale,
    input.noiseScale,
    options.noise_scale,
    options.noiseScale,
    env.TTS_NOISE_SCALE,
    preset.noise_scale,
  );
  const noiseScale = noiseScaleRaw === undefined ? undefined : validateRange("noise_scale", noiseScaleRaw, 0, 2);
  const noiseWRaw = firstNum(input.noise_w, input.noiseW, options.noise_w, options.noiseW, env.TTS_NOISE_W, preset.noise_w);
  const noiseW = noiseWRaw === undefined ? undefined : validateRange("noise_w", noiseWRaw, 0, 2);
  const sentenceSilenceRaw = firstNum(
    input.sentence_silence,
    input.sentenceSilence,
    options.sentence_silence,
    options.sentenceSilence,
    env.TTS_SENTENCE_SILENCE,
    preset.sentence_silence,
  );
  const sentenceSilence =
    sentenceSilenceRaw === undefined ? undefined : validateRange("sentence_silence", sentenceSilenceRaw, 0, 5);
  const volumeRaw = firstNum(input.volume, options.volume, env.TTS_VOLUME);
  const volume = volumeRaw === undefined ? undefined : validateRange("volume", volumeRaw, 0.1, 3);
  const speakerRaw = firstNum(input.speaker, options.speaker, env.TTS_SPEAKER);
  const speaker = speakerRaw === undefined ? undefined : Math.round(validateRange("speaker", speakerRaw, 0, 100));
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
  const ssml =
    input.ssml !== undefined
      ? Boolean(input.ssml)
      : options.ssml === true || env.TTS_SSML === "1" || /^<speak[\s>]/i.test(text);

  const engineRaw = firstStr(input.engine, options.engine, env.TTS_ENGINE, installed.engine) ?? "auto";
  const engineOpt = engineRaw.toLowerCase().replace(/_/g, "-").replace(/^espeakng$/, "espeak-ng");
  if (!["auto", "piper", "espeak-ng", "espeak", "rhvoice", "silero"].includes(engineOpt)) {
    throw new Error('engine must be "auto", "piper", "espeak-ng", "espeak", "rhvoice" or "silero"');
  }
  const rawStress = input.stress ?? input.ruaccent ?? options.stress ?? options.ruaccent ?? env.TTS_STRESS ?? env.TTS_RUACCENT ?? "auto";
  let stressMode: "auto" | "on" | "off";
  if (typeof rawStress === "boolean") stressMode = rawStress ? "on" : "off";
  else {
    const v = String(rawStress).trim().toLowerCase();
    if (["on", "true", "yes", "1", "force"].includes(v)) stressMode = "on";
    else if (["off", "false", "no", "0", "none"].includes(v)) stressMode = "off";
    else if (["auto", ""].includes(v)) stressMode = "auto";
    else throw new Error('stress/ruaccent must be "auto", "on" or "off"');
  }

  const outDirRaw = firstStr(options.outDir, env.TTS_OUT_DIR, installed.out_dir) ?? ".tools/tts/out";
  const outDir = resolveProjectPath(projectDir, outDirRaw);
  const modelsDirRaw = firstStr(options.modelsDir, env.TTS_PIPER_MODELS_DIR, env.TG_AGENT_PIPER_MODELS_DIR, installed.models_dir);
  const modelsDir = modelsDirRaw ? resolveProjectPath(projectDir, modelsDirRaw) : join(ttsRoot, "models");

  const defaultVenvPiper =
    process.platform === "win32"
      ? existingFirst([join(ttsRoot, "venv", "Scripts", "piper.exe")])
      : existingFirst([join(ttsRoot, "venv", "bin", "piper")]);
  const piperBinRaw =
    firstStr(options.piperBin, env.TTS_PIPER_BIN, env.TG_AGENT_PIPER_BIN, installed.piper_bin, defaultVenvPiper) ??
    "piper";
  const piperBin = resolveBin(projectDir, piperBinRaw) ?? "piper";
  const explicitModelRaw = firstStr(
    options.piperModel,
    env.TTS_PIPER_MODEL,
    env.TG_AGENT_PIPER_MODEL,
    installed.piper_model,
  );
  const voiceInput = firstStr(input.voice);
  const voiceCfg = firstStr(options.voice, env.TTS_VOICE, env.TG_AGENT_TTS_VOICE, env.TG_AGENT_PIPER_VOICE);

  const localEspeakCandidates = [
    process.platform === "win32" ? join(ttsRoot, "bin", "espeak-ng.exe") : join(ttsRoot, "bin", "espeak-ng"),
    process.platform === "win32" ? join(ttsRoot, "espeak", "espeak-ng.exe") : join(ttsRoot, "espeak", "usr", "bin", "espeak-ng"),
  ];
  const localEspeak = existingFirst(localEspeakCandidates);
  const espeakConfiguredRaw = firstStr(
    options.espeakBin,
    env.TTS_ESPEAK_BIN,
    env.TG_AGENT_ESPEAK_BIN,
    installed.espeak_bin,
    localEspeak,
  );
  const espeakConfigured = resolveBin(projectDir, espeakConfiguredRaw);
  const espeakCommands = process.platform === "win32" ? ["espeak-ng.exe", "espeak-ng"] : ["espeak-ng", "espeak"];
  const espeakBins: string[] = [];
  if (espeakConfigured) espeakBins.push(espeakConfigured);
  for (const c of espeakCommands) if (!espeakBins.includes(c)) espeakBins.push(c);

  const localFfmpeg =
    process.platform === "win32"
      ? existingFirst([join(ttsRoot, "ffmpeg", "bin", "ffmpeg.exe")])
      : existingFirst([join(ttsRoot, "ffmpeg", "ffmpeg")]);
  const ffmpegBin =
    resolveBin(
      projectDir,
      firstStr(options.ffmpegBin, env.TTS_FFMPEG_BIN, env.TG_AGENT_FFMPEG_BIN, installed.ffmpeg_bin, localFfmpeg) ??
        "ffmpeg",
    ) ?? "ffmpeg";

  const timeoutMs = Math.max(1000, Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 60_000);

  const repoScript = (name: string): string => {
    try {
      return fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));
    } catch {
      return join(projectDir, "scripts", name);
    }
  };
  const win = process.platform === "win32";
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
    firstStr(options.ruaccentScript, env.TTS_RUACCENT_SCRIPT, repoScript("ruaccent_text.py"))!,
  );
  const ruaccentCacheRaw = firstStr(
    options.ruaccentCache,
    env.TTS_RUACCENT_CACHE,
    env.TG_AGENT_RUACCENT_CACHE,
    installed.ruaccent_cache,
  );
  const ruaccentCache = resolveProjectPath(projectDir, ruaccentCacheRaw ?? join(ttsRoot, "ruaccent", "cache"));
  const siblingPiperPython = (() => {
    try {
      const d = dirname(piperBin);
      const p = join(d, win ? "python.exe" : "python");
      return existsSync(p) ? p : undefined;
    } catch {
      return undefined;
    }
  })();
  const localVenvPython = existingFirst([
    win ? join(ttsRoot, "venv", "Scripts", "python.exe") : join(ttsRoot, "venv", "bin", "python"),
  ]);
  const piperPython = resolveBin(
    projectDir,
    firstStr(
      options.piperPython,
      env.TTS_PIPER_PYTHON,
      siblingPiperPython,
      localVenvPython,
      win ? "python" : "python3",
    ),
  )!;
  const piperAccentScript = resolveProjectPath(
    projectDir,
    firstStr(options.piperAccentScript, env.TTS_PIPER_ACCENT_SCRIPT, repoScript("piper_accent.py"))!,
  );

  const localRhvoice = existingFirst([win ? join(ttsRoot, "bin", "rhvoice-test.exe") : join(ttsRoot, "bin", "rhvoice-test")]);
  const rhvoiceBin = resolveBin(
    projectDir,
    firstStr(options.rhvoiceBin, env.TTS_RHVVOICE_BIN, env.TG_AGENT_RHVVOICE_BIN, installed.rhvoice_bin, localRhvoice) ??
      "rhvoice-test",
  )!;
  const rhvoiceVoice =
    firstStr(
      input.voice,
      engineOpt === "rhvoice" ? options.voice : undefined,
      options.rhvoiceVoice,
      env.TTS_RHVVOICE_VOICE,
      env.TG_AGENT_RHVVOICE_VOICE,
    ) ?? "elena";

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
    firstStr(options.sileroScript, env.TTS_SILERO_SCRIPT, installed.silero_script, repoScript("silero_tts.py"))!,
  );
  const sileroModel = firstStr(options.sileroModel, env.TTS_SILERO_MODEL, "v4_ru")!;
  const sileroVoice =
    firstStr(
      input.voice,
      engineOpt === "silero" ? options.voice : undefined,
      options.sileroVoice,
      env.TTS_SILERO_VOICE,
      env.TG_AGENT_SILERO_VOICE,
    ) ?? "aidar";
  const sileroCacheDir = resolveProjectPath(
    projectDir,
    firstStr(options.sileroCacheDir, env.TTS_SILERO_CACHE, installed.silero_cache) ?? join(ttsRoot, "silero", "cache"),
  );

  const candidates: TtsCandidate[] = [];
  const configErrors: string[] = [];
  const addPiper = () => {
    const resolved = resolvePiperModel(voiceInput ?? voiceCfg, modelsDir, explicitModelRaw, projectDir);
    if (resolved.model) candidates.push({ kind: "piper", bin: piperBin, model: resolved.model });
    else configErrors.push(`piper: ${resolved.error}`);
  };
  const addEspeak = (limits: string[] = espeakBins) => {
    for (const bin of limits) {
      if (bin && !candidates.some((c) => c.kind === "espeak" && c.bin === bin)) {
        candidates.push({ kind: "espeak", bin });
      }
    }
  };
  const addRhvoice = () => candidates.push({ kind: "rhvoice", bin: rhvoiceBin });
  const addSilero = () => candidates.push({ kind: "silero", bin: sileroPython });
  const override = resolveBin(projectDir, firstStr(env.TTS_BIN, env.TG_AGENT_TTS_BIN));
  if (override) {
    const looksPiper =
      /piper/i.test(basename(override)) ||
      engineOpt === "piper" ||
      (!!explicitModelRaw && engineOpt !== "espeak" && engineOpt !== "espeak-ng" && !/espeak/i.test(override));
    if (looksPiper) {
      const resolved = resolvePiperModel(voiceInput ?? voiceCfg, modelsDir, explicitModelRaw, projectDir);
      if (resolved.model) candidates.push({ kind: "piper", bin: override, model: resolved.model });
      else configErrors.push(`piper: ${resolved.error}`);
    } else {
      candidates.push({ kind: "espeak", bin: override });
    }
  } else if (engineOpt === "piper") {
    addPiper();
  } else if (engineOpt === "espeak-ng" || engineOpt === "espeak") {
    addEspeak();
  } else if (engineOpt === "rhvoice") {
    addRhvoice();
  } else if (engineOpt === "silero") {
    addSilero();
  } else {
    addPiper();
    addEspeak();
  }

  const espeakVoice = firstStr(input.voice, env.TTS_ESPEAK_VOICE) ?? "ru";
  const espeakSpeed = Math.round(Math.min(450, Math.max(80, (175 * rate) / baseLengthScale)));

  return {
    text,
    projectDir,
    ttsRoot,
    outDir,
    modelsDir,
    piperBin,
    espeakBins,
    ffmpegBin,
    timeoutMs,
    engineOpt,
    stressMode,
    ruaccentPython,
    ruaccentScript,
    ruaccentCache,
    piperPython,
    piperAccentScript,
    rhvoiceBin,
    rhvoiceVoice,
    sileroPython,
    sileroScript,
    sileroModel,
    sileroVoice,
    sileroCacheDir,
    characterName,
    characterKey,
    rate,
    pitch,
    formant,
    resonance,
    lengthScaleRaw,
    baseLengthScale,
    effectiveLengthScale,
    noiseScale,
    noiseW,
    sentenceSilence,
    volume,
    speaker,
    espeakVoice,
    espeakSpeed,
    espeakPitch,
    espeakRange,
    ssml,
    candidates,
    configErrors,
  };
}

export function buildPiperArgs(settings: ResolvedTtsSettings, model: string, wavPath: string): string[] {
  const args = ["--model", model, "--output_file", wavPath];
  if (settings.speaker !== undefined) args.push("--speaker", String(settings.speaker));
  if (settings.lengthScaleRaw !== undefined || settings.rate !== 1) {
    args.push("--length_scale", settings.effectiveLengthScale.toFixed(4));
  }
  if (settings.noiseScale !== undefined) args.push("--noise_scale", String(settings.noiseScale));
  if (settings.noiseW !== undefined) args.push("--noise_w", String(settings.noiseW));
  if (settings.sentenceSilence !== undefined) args.push("--sentence_silence", String(settings.sentenceSilence));
  if (settings.volume !== undefined) args.push("--volume", String(settings.volume));
  return args;
}

export function buildEspeakArgs(settings: ResolvedTtsSettings, txtPath: string, wavPath: string): string[] {
  const args = ["-v", settings.espeakVoice, "-f", txtPath, "-w", wavPath, "-s", String(settings.espeakSpeed)];
  if (settings.espeakPitch !== undefined) args.push("-p", String(settings.espeakPitch));
  if (settings.espeakRange !== undefined) args.push("-P", String(settings.espeakRange));
  if (settings.volume !== undefined) {
    args.push("-a", String(Math.round(Math.min(200, Math.max(0, settings.volume * 100)))));
  }
  if (settings.ssml) args.push("-m");
  return args;
}

export function buildRhvoiceArgs(settings: ResolvedTtsSettings, txtPath: string, wavPath: string): string[] {
  const args = ["-p", settings.rhvoiceVoice, "-i", txtPath, "-o", wavPath];
  if (Math.abs(settings.rate - 1) > 1e-9) args.push("-r", String(Math.round(settings.rate * 100)));
  if (settings.volume !== undefined) args.push("-v", String(Math.round(Math.min(200, Math.max(0, settings.volume * 100)))));
  if (settings.ssml) args.push("-s");
  return args;
}

export function buildSileroArgs(settings: ResolvedTtsSettings, txtPath: string, wavPath: string): string[] {
  return [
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
  timeoutMs = 60_000,
  signal?: AbortSignal,
): Promise<SpawnResult> {
  return new Promise((resolvePromise) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    let child: ReturnType<typeof spawn> | undefined;
    const finish = (res: SpawnResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
      resolvePromise(res);
    };
    const onAbort = () => {
      try {
        child?.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish({
        code: null,
        stdout,
        stderr,
        error: Object.assign(new Error("aborted"), { code: "ABORT_ERR" }) as NodeJS.ErrnoException,
      });
    };
    const timer = setTimeout(() => {
      try {
        child?.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish({
        code: null,
        stdout,
        stderr,
        error: Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }) as NodeJS.ErrnoException,
      });
    }, timeoutMs);
    timer.unref?.();
    if (signal?.aborted) return onAbort();
    signal?.addEventListener?.("abort", onAbort, { once: true });
    try {
      child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      finish({ code: null, stdout, stderr, error: e as NodeJS.ErrnoException });
      return;
    }
    child.on("error", (e) => finish({ code: null, stdout, stderr, error: e as NodeJS.ErrnoException }));
    child.stdout?.on("data", (d) => (stdout += d.toString()));
    child.stderr?.on("data", (d) => (stderr += d.toString()));
    child.on("close", (code) => finish({ code, stdout, stderr }));
    if (stdinText !== undefined) child.stdin?.end(stdinText);
    else child.stdin?.end();
  });
}

export interface SynthesizeDeps {
  spawnCapture?: typeof spawnCapture;
  signal?: AbortSignal;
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
  const originalText = settings.text;
  let accentText = originalText;
  let accentUsed = false;

  // Optional ruaccent pass: '+' before stressed vowel and restored ё.
  if (settings.stressMode !== "off" && /[А-Яа-яЁё]/.test(originalText)) {
    const ruOk = existsSync(settings.ruaccentPython) && existsSync(settings.ruaccentScript);
    if (!ruOk) {
      if (settings.stressMode === "on") {
        cleanupTemp();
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
      if (!rr.error && rr.code === 0 && rr.stdout.trim()) {
        accentText = rr.stdout.trim();
        accentUsed = true;
      } else if (settings.stressMode === "on") {
        cleanupTemp();
        const detail = rr.error?.message ?? (rr.stderr.trim() || `exit ${rr.code}`);
        throw new Error(`ruaccent failed: ${detail}`);
      }
    }
  }

  // Piper's espeak-ng phonemizer would speak literal '+' as "плюс": convert accented text to
  // piper [[raw phonemes]] blocks with stress relocated to the ruaccent-selected vowel.
  let piperText = originalText;
  let piperAccentOk = false;
  if (accentUsed && settings.candidates.some((c) => c.kind === "piper")) {
    const canConvert = existsSync(settings.piperPython) && existsSync(settings.piperAccentScript);
    if (!canConvert) {
      if (settings.stressMode === "on") {
        cleanupTemp();
        throw new Error(
          `Piper stress conversion is required but unavailable: python="${settings.piperPython}", ` +
            `script="${settings.piperAccentScript}".`,
        );
      }
    } else {
      const pr = await run(
        settings.piperPython,
        [settings.piperAccentScript],
        accentText,
        settings.timeoutMs,
        deps.signal,
      );
      if (!pr.error && pr.code === 0 && pr.stdout.trim().startsWith("[[")) {
        piperText = pr.stdout.trim();
        piperAccentOk = true;
      } else if (settings.stressMode === "on") {
        cleanupTemp();
        const detail = pr.error?.message ?? (pr.stderr.trim() || `exit ${pr.code}`);
        throw new Error(`Piper accent conversion failed: ${detail}`);
      }
    }
  }

  const candidateTextFor = (cand: TtsCandidate): string => {
    if (cand.kind === "piper") return piperAccentOk ? piperText : originalText;
    if (cand.kind === "espeak") return accentUsed ? accentText.replace(/\+/g, "") : originalText;
    return accentUsed ? accentText : originalText;
  };

  const synthErrors = [...settings.configErrors];
  let synthesizedBy: TtsCandidate | undefined;
  for (const cand of settings.candidates) {
    try {
      if (existsSync(wavPath)) unlinkSync(wavPath);
    } catch {
      // ignore
    }
    const candText = candidateTextFor(cand);
    let r: SpawnResult;
    if (cand.kind === "piper") {
      r = await run(
        cand.bin,
        buildPiperArgs(settings, cand.model!, wavPath),
        candText,
        settings.timeoutMs,
        deps.signal,
      );
    } else {
      writeFileSync(txtPath, candText, "utf8");
      const args =
        cand.kind === "espeak"
          ? buildEspeakArgs(settings, txtPath, wavPath)
          : cand.kind === "rhvoice"
            ? buildRhvoiceArgs(settings, txtPath, wavPath)
            : buildSileroArgs(settings, txtPath, wavPath);
      r = await run(cand.bin, args, undefined, settings.timeoutMs, deps.signal);
    }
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
    cleanupTemp();
    throw new Error(
      `Local TTS is unavailable (piper/espeak-ng/rhvoice/silero): ${synthErrors.join("; ") || "binary not found"}. ` +
        "Run scripts/install_tts.py or set options (modelsDir/piperBin/espeakBin/rhvoiceBin/sileroPython) " +
        "or env TTS_PIPER_* / TTS_ESPEAK_BIN / TTS_RHVVOICE_BIN / TTS_SILERO_PYTHON.",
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
  if ((ff.error || ff.code !== 0) && chain.includes("rubberband=")) {
    chain = buildFfmpegFilters(settings, false, synthesizedBy.kind);
    ff = await runFfmpeg(chain);
  }
  cleanupTemp();
  if (ff.error || ff.code !== 0 || !existsSync(oggPath) || statSync(oggPath).size === 0) {
    try {
      if (existsSync(oggPath)) unlinkSync(oggPath);
    } catch {
      // ignore
    }
    const detail = ff.error?.message ?? (ff.stderr.trim() || `ffmpeg exit ${ff.code}`);
    throw new Error(`TTS: ffmpeg failed to convert voice to ogg/opus: ${detail}`);
  }

  const stressApplied = accentUsed && (synthesizedBy.kind === "piper" ? piperAccentOk : true);
  const usedVoice =
    synthesizedBy.kind === "piper"
      ? basename(synthesizedBy.model!).replace(/\.onnx$/i, "")
      : synthesizedBy.kind === "espeak"
        ? settings.espeakVoice
        : synthesizedBy.kind === "rhvoice"
          ? settings.rhvoiceVoice
          : settings.sileroVoice;
  const knobs: string[] = [];
  if (stressApplied) knobs.push("stress=ruaccent");
  if (settings.characterName) knobs.push(`character=${settings.characterName}`);
  if (settings.rate !== 1) knobs.push(`rate=${settings.rate}`);
  if (settings.pitch !== 0) knobs.push(`pitch=${settings.pitch}st`);
  if (settings.formant !== "preserved") knobs.push(`formant=${settings.formant}`);
  if (settings.resonance !== 0) knobs.push(`resonance=${settings.resonance}`);
  if (synthesizedBy.kind === "piper") {
    if (settings.lengthScaleRaw !== undefined || settings.rate !== 1) {
      knobs.push(`length_scale=${settings.effectiveLengthScale.toFixed(3)}`);
    }
    if (settings.noiseScale !== undefined) knobs.push(`noise_scale=${settings.noiseScale}`);
    if (settings.noiseW !== undefined) knobs.push(`noise_w=${settings.noiseW}`);
    if (settings.sentenceSilence !== undefined) knobs.push(`sentence_silence=${settings.sentenceSilence}`);
    if (settings.speaker !== undefined) knobs.push(`speaker=${settings.speaker}`);
    if (stressApplied) knobs.push("piper_phonemes=true");
  } else if (synthesizedBy.kind === "espeak") {
    knobs.push(`espeak_speed=${settings.espeakSpeed}`);
    if (settings.espeakPitch !== undefined) knobs.push(`espeak_pitch=${settings.espeakPitch}`);
    if (settings.espeakRange !== undefined) knobs.push(`espeak_range=${settings.espeakRange}`);
    if (settings.ssml) knobs.push("ssml");
  } else if (synthesizedBy.kind === "silero") {
    knobs.push(`silero_model=${settings.sileroModel}`);
  }
  return {
    path: oggPath,
    bytes: statSync(oggPath).size,
    engine: synthesizedBy.kind,
    voice: usedVoice,
    character: settings.characterName,
    stress: stressApplied ? "ruaccent" : "off",
    knobs,
  };
}
