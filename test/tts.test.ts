import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  TTS_CHARACTER_ALIASES,
  TTS_CHARACTER_PRESETS,
  buildEspeakArgs,
  buildFfmpegFilters,
  buildPiperArgs,
  buildRhvoiceArgs,
  buildSileroArgs,
  defaultTtsRoot,
  loadInstalledPaths,
  resolvePiperModel,
  resolveProjectPath,
  resolveTtsSettings,
  synthesizeSpeech,
} from "../src/core.ts";

test("tts core: character presets/aliases and path helpers", () => {
  assert.ok(TTS_CHARACTER_PRESETS.cheerful);
  assert.equal(TTS_CHARACTER_ALIASES["весёлый"], "cheerful");
  assert.equal(TTS_CHARACTER_ALIASES.strict, "serious");
  assert.equal(TTS_CHARACTER_ALIASES["рассказчик"], "storyteller");
  assert.equal(resolveProjectPath("/p/Assistant", ".tools/tts/out"), "/p/Assistant/.tools/tts/out");
  assert.equal(resolveProjectPath("/p/Assistant", "/abs/out"), "/abs/out");
  assert.equal(defaultTtsRoot("/p/Assistant"), "/p/Assistant/.tools/tts");
});

test("tts core: settings resolution, voice model selection and engine args", () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-core-"));
  try {
    const models = join(dir, ".tools", "tts", "models");
    mkdirSync(models, { recursive: true });
    for (const v of ["irina", "denis"]) writeFileSync(join(models, `ru_RU-${v}-medium.onnx`), Buffer.from([1]));
    writeFileSync(join(models, "ru_RU-irina-medium.onnx.json"), "{}");
    const s = resolveTtsSettings(
      { text: "Привет", voice: "denis", character: "cheerful", rate: 1.2, length_scale: 1.2, noise_scale: 0.6, noise_w: 0.4, sentence_silence: 0.25, speaker: 0, volume: 1.1, pitch: 2, formant: "preserved", resonance: 2 },
      { modelsDir: models, outDir: ".tools/tts/out" },
      dir,
      {},
    );
    assert.equal(s.outDir, join(dir, ".tools", "tts", "out"));
    assert.equal(s.characterName, "cheerful");
    assert.equal(s.rate, 1.2);
    assert.ok(Math.abs(s.effectiveLengthScale - 1.0) < 1e-9);
    assert.ok(Math.abs(s.pitch - 2) < 1e-9);
    assert.equal(s.candidates[0]?.kind, "piper");
    assert.equal(s.candidates[0]?.model, join(models, "ru_RU-denis-medium.onnx"));
    const pArgs = buildPiperArgs(s, s.candidates[0]!.model!, "/tmp/x.wav");
    assert.equal(pArgs[pArgs.indexOf("--model") + 1], join(models, "ru_RU-denis-medium.onnx"));
    assert.equal(Number(pArgs[pArgs.indexOf("--length_scale") + 1]), 1);
    assert.equal(pArgs[pArgs.indexOf("--noise_scale") + 1], "0.6");
    assert.equal(pArgs[pArgs.indexOf("--noise_w") + 1], "0.4");
    assert.equal(pArgs[pArgs.indexOf("--sentence_silence") + 1], "0.25");
    assert.equal(pArgs[pArgs.indexOf("--speaker") + 1], "0");
    assert.equal(pArgs[pArgs.indexOf("--volume") + 1], "1.1");
    const rb = buildFfmpegFilters(s, true);
    assert.match(rb, /rubberband=pitch=1\.122462:formant=preserved/);
    assert.match(rb, /equalizer=f=300:t=q:w=1\.2:g=2/);
    const fb = buildFfmpegFilters(s, false);
    assert.match(fb, /asetrate=.*atempo=/);
    assert.match(fb, /equalizer=f=300/);

    // espeak args mapping
    const es = resolveTtsSettings(
      { text: "x", engine: "espeak", voice: "ru+f3", rate: 1.2, espeak_pitch: 70, espeak_range: 60, ssml: true, volume: 0.8 },
      {},
      dir,
      {},
    );
    const eArgs = buildEspeakArgs(es, "/tmp/x.txt", "/tmp/x.wav");
    assert.equal(eArgs[eArgs.indexOf("-v") + 1], "ru+f3");
    assert.equal(eArgs[eArgs.indexOf("-s") + 1], "210");
    assert.equal(eArgs[eArgs.indexOf("-p") + 1], "70");
    assert.equal(eArgs[eArgs.indexOf("-P") + 1], "60");
    assert.equal(eArgs[eArgs.indexOf("-a") + 1], "80");
    assert.ok(eArgs.includes("-m"));

    // validation and errors
    assert.throws(() => resolveTtsSettings({ text: "  " }, {}, dir, {}), /text is required/);
    assert.throws(() => resolveTtsSettings({ text: "x", character: "nope" }, {}, dir, {}), /Unknown voice character/);
    assert.throws(() => resolveTtsSettings({ text: "x", formant: "bad" }, {}, dir, {}), /formant must be/);
    assert.throws(() => resolveTtsSettings({ text: "x", engine: "bad" }, {}, dir, {}), /engine must be/);
    assert.throws(() => resolveTtsSettings({ text: "x", pitch: 100 }, {}, dir, {}), /pitch must be/);
    assert.match(resolvePiperModel("nobody", models, undefined, dir).error ?? "", /voice "nobody" not found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function writeFakeEngine(file: string): void {
  writeFileSync(
    file,
    `#!/usr/bin/env node
const fs = require("fs");
const a = process.argv.slice(2);
if (process.env.FAKE_TTS_LOG) fs.appendFileSync(process.env.FAKE_TTS_LOG, JSON.stringify(a) + "\\n");
const out = a.includes("--output_file") ? a[a.indexOf("--output_file") + 1] : a[a.indexOf("-w") + 1];
function writeWav() {
  const rate = 8000, n = 1600, data = Buffer.alloc(n * 2);
  const hd = Buffer.alloc(44);
  hd.write("RIFF", 0); hd.writeUInt32LE(36 + data.length, 4); hd.write("WAVE", 8);
  hd.write("fmt ", 12); hd.writeUInt32LE(16, 16); hd.writeUInt16LE(1, 20); hd.writeUInt16LE(1, 22);
  hd.writeUInt32LE(rate, 24); hd.writeUInt32LE(rate * 2, 28); hd.writeUInt16LE(2, 32); hd.writeUInt16LE(16, 34);
  hd.write("data", 36); hd.writeUInt32LE(data.length, 40);
  fs.writeFileSync(out, Buffer.concat([hd, data]));
}
process.stdin.resume();
process.stdin.on("data", () => {});
process.stdin.on("end", () => { writeWav(); process.exit(0); });
`,
    "utf8",
  );
  chmodSync(file, 0o755);
}

test("synthesizeSpeech: fake piper + ffmpeg produce ogg under project .tools and honor options", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-int-"));
  const oldLog = process.env.FAKE_TTS_LOG;
  try {
    const models = join(dir, ".tools", "tts", "models");
    const bin = join(dir, ".tools", "tts", "bin");
    mkdirSync(models, { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(models, "ru_RU-irina-medium.onnx"), Buffer.from([1]));
    const fake = join(bin, "fake-piper.cjs");
    writeFakeEngine(fake);
    const log = join(dir, "args.log");
    const oldLogEnv = process.env.FAKE_TTS_LOG;
    process.env.FAKE_TTS_LOG = log;
    const res = await synthesizeSpeech(
      {
        text: "Проверка",
        voice: "irina",
        character: "cheerful",
        rate: 1.1,
        pitch: 2,
        formant: "preserved",
        resonance: 1.5,
      },
      { modelsDir: models, outDir: ".tools/tts/out", piperBin: fake, ffmpegBin: "ffmpeg" },
      dir,
      { ...process.env, PATH: process.env.PATH ?? "" },
    );
    if (oldLogEnv === undefined) delete process.env.FAKE_TTS_LOG; else process.env.FAKE_TTS_LOG = oldLogEnv;
    assert.ok(res.path.startsWith(join(dir, ".tools", "tts", "out")));
    assert.match(res.path, /tts_\d+_[a-z0-9]+\.ogg$/);
    assert.ok(existsSync(res.path));
    assert.ok(res.bytes > 100);
    assert.equal(readFileSync(res.path).subarray(0, 4).toString("latin1"), "OggS");
    assert.equal(res.engine, "piper");
    assert.match(res.voice, /ru_RU-irina-medium/);
    assert.ok(res.knobs.some((k) => k === "character=cheerful"));
    assert.ok(res.knobs.some((k) => k === "pitch=2st"));
    assert.ok(res.knobs.some((k) => k === "resonance=1.5"));
    const args = JSON.parse(readFileSync(log, "utf8").trim().split("\n").at(-1)!) as string[];
    assert.equal(args[args.indexOf("--model") + 1], join(models, "ru_RU-irina-medium.onnx"));
    assert.equal(args[args.indexOf("--noise_scale") + 1], "0.65");
    assert.equal(args[args.indexOf("--sentence_silence") + 1], "0.25");
  } finally {
    if (oldLog === undefined) delete process.env.FAKE_TTS_LOG;
    else process.env.FAKE_TTS_LOG = oldLog;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("synthesizeSpeech: fake espeak fallback args and clear missing-TTS error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-int2-"));
  const oldLog = process.env.FAKE_TTS_LOG;
  try {
    const bin = join(dir, ".tools", "tts", "bin");
    mkdirSync(bin, { recursive: true });
    const fake = join(bin, "fake-espeak-ng.cjs");
    writeFakeEngine(fake);
    const log = join(dir, "args.log");
    const oldLogEnv = process.env.FAKE_TTS_LOG;
    process.env.FAKE_TTS_LOG = log;
    const res = await synthesizeSpeech(
      { text: "<speak>Привет!</speak>", engine: "espeak", voice: "ru+f3", rate: 1.2, espeak_pitch: 70, espeak_range: 60, ssml: true },
      { outDir: ".tools/tts/out", espeakBin: fake, ffmpegBin: "ffmpeg" },
      dir,
      { ...process.env, PATH: process.env.PATH ?? "" },
    );
    if (oldLogEnv === undefined) delete process.env.FAKE_TTS_LOG; else process.env.FAKE_TTS_LOG = oldLogEnv;
    assert.ok(existsSync(res.path));
    assert.equal(res.engine, "espeak");
    assert.equal(res.voice, "ru+f3");
    const args = JSON.parse(readFileSync(log, "utf8").trim().split("\n").at(-1)!) as string[];
    assert.equal(args[args.indexOf("-v") + 1], "ru+f3");
    assert.equal(args[args.indexOf("-s") + 1], "210");
    assert.equal(args[args.indexOf("-p") + 1], "70");
    assert.equal(args[args.indexOf("-P") + 1], "60");
    assert.ok(args.includes("-m"));

    await assert.rejects(
      () =>
        synthesizeSpeech(
          { text: "x", engine: "piper" },
          { outDir: ".tools/tts/out", modelsDir: join(dir, "empty-models"), piperBin: "/nonexistent/piper-xyz" },
          dir,
          { PATH: "/nonexistent" },
        ),
      /Local TTS is unavailable/,
    );
  } finally {
    if (oldLog === undefined) delete process.env.FAKE_TTS_LOG;
    else process.env.FAKE_TTS_LOG = oldLog;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installed paths json is loaded and used as defaults; installer --help works", () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-inst-"));
  try {
    const ttsRoot = join(dir, ".tools", "tts");
    mkdirSync(ttsRoot, { recursive: true });
    writeFileSync(
      join(ttsRoot, "tts_paths.json"),
      JSON.stringify({ piper_bin: "/opt/piper", models_dir: "/opt/models", espeak_bin: "/opt/espeak", ffmpeg_bin: "/opt/ffmpeg", out_dir: "/opt/out" }),
    );
    const loaded = loadInstalledPaths(dir);
    assert.equal(loaded.piper_bin, "/opt/piper");
    const s = resolveTtsSettings({ text: "x" }, {}, dir, {});
    assert.equal(s.ttsRoot, ttsRoot);
    assert.equal(s.outDir, "/opt/out");
    assert.equal(s.modelsDir, "/opt/models");
    assert.equal(s.piperBin, "/opt/piper");
    const help = spawnSync("python3", [join(import.meta.dirname, "..", "scripts", "install_tts.py"), "--help"], { encoding: "utf8" });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /Install local TTS stack/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tts core: stress mode, rhvoice/silero settings and args", () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-core2-"));
  try {
    const auto = resolveTtsSettings({ text: "Привет" }, {}, dir, {});
    assert.equal(auto.stressMode, "auto");
    assert.equal(resolveTtsSettings({ text: "x", stress: "on" }, {}, dir, {}).stressMode, "on");
    assert.equal(resolveTtsSettings({ text: "x", ruaccent: "off" }, {}, dir, {}).stressMode, "off");
    assert.equal(resolveTtsSettings({ text: "x", stress: false }, {}, dir, {}).stressMode, "off");
    assert.equal(resolveTtsSettings({ text: "x", stress: true }, {}, dir, {}).stressMode, "on");
    assert.throws(() => resolveTtsSettings({ text: "x", stress: "maybe" }, {}, dir, {}), /stress\/ruaccent must be/);

    const rh = resolveTtsSettings({ text: "x", engine: "rhvoice", voice: "anna", rate: 1.2, volume: 0.8 }, {}, dir, {});
    assert.equal(rh.candidates[0].kind, "rhvoice");
    assert.equal(rh.rhvoiceVoice, "anna");
    const rArgs = buildRhvoiceArgs(rh, "/t.txt", "/w.wav");
    assert.deepEqual(rArgs, ["-p", "anna", "-i", "/t.txt", "-o", "/w.wav", "-r", "120", "-v", "80"]);

    const si = resolveTtsSettings({ text: "x", engine: "silero", voice: "baya", rate: 1.5 }, {}, dir, {});
    assert.equal(si.candidates[0].kind, "silero");
    assert.equal(si.sileroVoice, "baya");
    const sArgs = buildSileroArgs(si, "/t.txt", "/w.wav");
    assert.equal(sArgs[sArgs.indexOf("-p") + 1], "baya");
    assert.equal(sArgs[sArgs.indexOf("--sample-rate") + 1], "48000");
    assert.ok(sArgs.includes("--cache-dir"));
    assert.match(buildFfmpegFilters(si, true, "silero"), /atempo=1\.500000/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function wavScriptBody(): string {
  return `function writeWav(out) {
  const rate = 8000, n = 1600, data = Buffer.alloc(n * 2);
  const hd = Buffer.alloc(44);
  hd.write("RIFF", 0); hd.writeUInt32LE(36 + data.length, 4); hd.write("WAVE", 8);
  hd.write("fmt ", 12); hd.writeUInt32LE(16, 16); hd.writeUInt16LE(1, 20); hd.writeUInt16LE(1, 22);
  hd.writeUInt32LE(rate, 24); hd.writeUInt32LE(rate * 2, 28); hd.writeUInt16LE(2, 32); hd.writeUInt16LE(16, 34);
  hd.write("data", 36); hd.writeUInt32LE(data.length, 40);
  fs.writeFileSync(out, Buffer.concat([hd, data]));
}`;
}

test("synthesizeSpeech: stress/ruaccent pipeline for piper (raw phonemes) and silero (accented text)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-stress-"));
  try {
    const models = join(dir, ".tools", "tts", "models");
    const bin = join(dir, ".tools", "tts", "bin");
    mkdirSync(models, { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(models, "ru_RU-irina-medium.onnx"), Buffer.from([1]));
    writeFileSync(join(bin, "placeholder.txt"), "x");

    const fakeRuaccent = join(bin, "fake-ruaccent-python.cjs");
    writeFileSync(
      fakeRuaccent,
      `#!/usr/bin/env node
const fs = require("fs");
let input = ""; process.stdin.on("data", d => input += d); process.stdin.on("end", () => {
  if (process.env.FAKE_RU_LOG) fs.writeFileSync(process.env.FAKE_RU_LOG, input);
  process.stdout.write("Прив+ет! +Это пров+ерка.");
});`,
    );
    chmodSync(fakeRuaccent, 0o755);
    const fakeRuScript = join(bin, "ruaccent_text.py");
    writeFileSync(fakeRuScript, "# fake\n");

    const fakePiperAccent = join(bin, "fake-piper-accent-python.cjs");
    writeFileSync(
      fakePiperAccent,
      `#!/usr/bin/env node
const fs = require("fs");
let input = ""; process.stdin.on("data", d => input += d); process.stdin.on("end", () => {
  if (process.env.FAKE_PIPER_ACCENT_LOG) fs.writeFileSync(process.env.FAKE_PIPER_ACCENT_LOG, input);
  process.stdout.write("[[prʲivʲˈet ˈɛtə prʌvʲˈerka]]");
});`,
    );
    chmodSync(fakePiperAccent, 0o755);
    const fakePiperAccentScript = join(bin, "piper_accent.py");
    writeFileSync(fakePiperAccentScript, "# fake\n");

    const fakePiper = join(bin, "fake-piper.cjs");
    writeFileSync(
      fakePiper,
      `#!/usr/bin/env node
const fs = require("fs");
const a = process.argv.slice(2);
let input = ""; process.stdin.on("data", d => input += d); process.stdin.on("end", () => {
  if (process.env.FAKE_PIPER_STDIN) fs.writeFileSync(process.env.FAKE_PIPER_STDIN, input);
  const out = a[a.indexOf("--output_file") + 1];
  ${wavScriptBody()}
  writeWav(out); process.exit(0);
});`,
    );
    chmodSync(fakePiper, 0o755);
    const ruLog = join(dir, "ru.log");
    const accentLog = join(dir, "accent.log");
    const piperLog = join(dir, "piper.log");
    process.env.FAKE_RU_LOG = ruLog;
    process.env.FAKE_PIPER_ACCENT_LOG = accentLog;
    process.env.FAKE_PIPER_STDIN = piperLog;
    const res = await synthesizeSpeech(
      { text: "Привет! Это проверка.", voice: "irina", engine: "piper", stress: "on" },
      {
        modelsDir: models,
        outDir: ".tools/tts/out",
        piperBin: fakePiper,
        piperPython: fakePiperAccent,
        piperAccentScript: fakePiperAccentScript,
        ruaccentPython: fakeRuaccent,
        ruaccentScript: fakeRuScript,
        ruaccentCache: join(dir, "ru-cache"),
        ffmpegBin: "ffmpeg",
      },
      dir,
      { ...process.env, PATH: process.env.PATH ?? "" },
    );
    assert.equal(res.engine, "piper");
    assert.equal(res.stress, "ruaccent");
    assert.ok(res.knobs.includes("stress=ruaccent"));
    assert.ok(res.knobs.includes("piper_phonemes=true"));
    assert.equal(readFileSync(ruLog, "utf8"), "Привет! Это проверка.");
    assert.equal(readFileSync(accentLog, "utf8"), "Прив+ет! +Это пров+ерка.");
    assert.equal(readFileSync(piperLog, "utf8"), "[[prʲivʲˈet ˈɛtə prʌvʲˈerka]]");

    // Silero receives accented text with '+' directly
    const fakeSileroPython = join(bin, "fake-silero-python.cjs");
    writeFileSync(
      fakeSileroPython,
      `#!/usr/bin/env node
const fs = require("fs");
const a = process.argv.slice(2);
const txt = a[a.indexOf("-i") + 1];
if (process.env.FAKE_SILERO_TXT) fs.writeFileSync(process.env.FAKE_SILERO_TXT, fs.readFileSync(txt, "utf8"));
const out = a[a.indexOf("-o") + 1];
${wavScriptBody()}
writeWav(out);`,
    );
    chmodSync(fakeSileroPython, 0o755);
    const sileroTxtLog = join(dir, "silero.txt");
    process.env.FAKE_SILERO_TXT = sileroTxtLog;
    const resSi = await synthesizeSpeech(
      { text: "Привет! Это проверка.", engine: "silero", voice: "baya", rate: 1.5, stress: "on" },
      {
        outDir: ".tools/tts/out",
        sileroPython: fakeSileroPython,
        ruaccentPython: fakeRuaccent,
        ruaccentScript: fakeRuScript,
        ruaccentCache: join(dir, "ru-cache"),
        ffmpegBin: "ffmpeg",
      },
      dir,
      { ...process.env, PATH: process.env.PATH ?? "" },
    );
    assert.equal(resSi.engine, "silero");
    assert.equal(resSi.voice, "baya");
    assert.equal(resSi.stress, "ruaccent");
    assert.equal(readFileSync(sileroTxtLog, "utf8"), "Прив+ет! +Это пров+ерка.");
    assert.ok(resSi.knobs.includes("stress=ruaccent"));
    assert.ok(resSi.knobs.includes("rate=1.5"));

    // stress=on without ruaccent is a clear error
    delete process.env.FAKE_RU_LOG;
    await assert.rejects(
      () =>
        synthesizeSpeech(
          { text: "Привет", engine: "espeak", stress: "on" },
          { outDir: ".tools/tts/out", ruaccentPython: "/nonexistent/ruaccent-python", ruaccentScript: "/nonexistent/ruaccent.py" },
          dir,
          { PATH: "/nonexistent" },
        ),
      /Stress analysis \(ruaccent\) is required but unavailable/,
    );
  } finally {
    delete process.env.FAKE_RU_LOG;
    delete process.env.FAKE_PIPER_ACCENT_LOG;
    delete process.env.FAKE_PIPER_STDIN;
    delete process.env.FAKE_SILERO_TXT;
    rmSync(dir, { recursive: true, force: true });
  }
});
