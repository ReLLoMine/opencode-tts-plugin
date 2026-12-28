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
