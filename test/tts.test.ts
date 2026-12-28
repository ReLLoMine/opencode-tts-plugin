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
  buildSileroArgs,
  defaultTtsRoot,
  loadInstalledPaths,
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

test("tts core: silero default/fallback settings, espeak args and ffmpeg filters", () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-core-"));
  try {
    const auto = resolveTtsSettings({ text: "Привет" }, {}, dir, {});
    assert.equal(auto.engineOpt, "auto");
    assert.equal(auto.stressMode, "auto");
    assert.equal(auto.candidates[0].kind, "silero");
    assert.ok(auto.candidates.length >= 2 && auto.candidates.slice(1).every((c) => c.kind === "espeak"));
    assert.equal(auto.sileroVoice, "aidar");
    assert.equal(auto.sileroModel, "v4_ru");

    const s = resolveTtsSettings(
      { text: "Привет", voice: "baya", character: "cheerful", rate: 1.5, pitch: 2, formant: "preserved", resonance: 2 },
      { outDir: ".tools/tts/out", sileroModel: "v4_ru" },
      dir,
      {},
    );
    assert.equal(s.characterName, "cheerful");
    assert.equal(s.rate, 1.5);
    assert.equal(s.sileroVoice, "baya");
    assert.equal(buildSileroArgs(s, "/t", "/w")[1], "-p");
    assert.equal(buildSileroArgs(s, "/t", "/w")[2], "baya");
    assert.equal(buildSileroArgs(s, "/t", "/w")[buildSileroArgs(s, "/t", "/w").indexOf("--cache-dir") + 1], s.sileroCacheDir);
    const filters = buildFfmpegFilters(s, true, "silero");
    assert.match(filters, /rubberband=pitch=1\.122462:formant=preserved/);
    assert.match(filters, /atempo=1\.500000/);
    assert.match(filters, /equalizer=f=300:t=q:w=1\.2:g=2/);
    assert.match(buildFfmpegFilters(s, false, "silero"), /asetrate=.*atempo=/);

    // stress modes
    assert.equal(resolveTtsSettings({ text: "x", stress: "on" }, {}, dir, {}).stressMode, "on");
    assert.equal(resolveTtsSettings({ text: "x", ruaccent: "off" }, {}, dir, {}).stressMode, "off");
    assert.equal(resolveTtsSettings({ text: "x", stress: false }, {}, dir, {}).stressMode, "off");
    assert.equal(resolveTtsSettings({ text: "x", stress: true }, {}, dir, {}).stressMode, "on");
    assert.throws(() => resolveTtsSettings({ text: "x", stress: "maybe" }, {}, dir, {}), /stress\/ruaccent must be/);

    // espeak engine gets voice/intonation args and does not reuse silero voice
    const es = resolveTtsSettings(
      { text: "x", engine: "espeak", voice: "ru+f3", rate: 1.2, espeak_pitch: 70, espeak_range: 60, ssml: true, volume: 0.8 },
      {},
      dir,
      {},
    );
    assert.ok(es.candidates.length >= 1 && es.candidates.every((c) => c.kind === "espeak"));
    assert.equal(es.espeakVoice, "ru+f3");
    const eArgs = buildEspeakArgs(es, "/tmp/x.txt", "/tmp/x.wav");
    assert.equal(eArgs[eArgs.indexOf("-v") + 1], "ru+f3");
    assert.equal(eArgs[eArgs.indexOf("-s") + 1], "210");
    assert.equal(eArgs[eArgs.indexOf("-p") + 1], "70");
    assert.equal(eArgs[eArgs.indexOf("-P") + 1], "60");
    assert.equal(eArgs[eArgs.indexOf("-a") + 1], "80");
    assert.ok(eArgs.includes("-m"));

    // validation
    assert.throws(() => resolveTtsSettings({ text: "  " }, {}, dir, {}), /text is required/);
    assert.throws(() => resolveTtsSettings({ text: "x", character: "nope" }, {}, dir, {}), /Unknown voice character/);
    assert.throws(() => resolveTtsSettings({ text: "x", formant: "bad" }, {}, dir, {}), /formant must be/);
    assert.throws(() => resolveTtsSettings({ text: "x", engine: "piper" }, {}, dir, {}), /engine must be/);
    assert.throws(() => resolveTtsSettings({ text: "x", pitch: 100 }, {}, dir, {}), /pitch must be/);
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

test("synthesizeSpeech: Silero + ruaccent stress pipeline and ogg under project .tools", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-stress-"));
  try {
    const bin = join(dir, ".tools", "tts", "bin");
    mkdirSync(bin, { recursive: true });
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

    const fakeSileroPython = join(bin, "fake-silero-python.cjs");
    writeFileSync(
      fakeSileroPython,
      `#!/usr/bin/env node
const fs = require("fs");
const a = process.argv.slice(2);
const txt = a[a.indexOf("-i") + 1];
if (process.env.FAKE_SILERO_TXT) fs.writeFileSync(process.env.FAKE_SILERO_TXT, fs.readFileSync(txt, "utf8"));
if (process.env.FAKE_SILERO_ARGS) fs.writeFileSync(process.env.FAKE_SILERO_ARGS, JSON.stringify(a));
const out = a[a.indexOf("-o") + 1];
${wavScriptBody()}
writeWav(out);`,
    );
    chmodSync(fakeSileroPython, 0o755);
    const ruLog = join(dir, "ru.log");
    const sileroTxtLog = join(dir, "silero.txt");
    const sileroArgsLog = join(dir, "silero_args.json");
    process.env.FAKE_RU_LOG = ruLog;
    process.env.FAKE_SILERO_TXT = sileroTxtLog;
    process.env.FAKE_SILERO_ARGS = sileroArgsLog;
    const res = await synthesizeSpeech(
      { text: "Привет! Это проверка.", voice: "baya", engine: "silero", rate: 1.5, stress: "on" },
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
    assert.ok(res.path.startsWith(join(dir, ".tools", "tts", "out")));
    assert.match(res.path, /tts_\d+_[a-z0-9]+\.ogg$/);
    assert.ok(existsSync(res.path));
    assert.ok(res.bytes > 100);
    assert.equal(readFileSync(res.path).subarray(0, 4).toString("latin1"), "OggS");
    assert.equal(res.engine, "silero");
    assert.equal(res.voice, "baya");
    assert.equal(res.stress, "ruaccent");
    assert.ok(res.knobs.includes("stress=ruaccent"));
    assert.ok(res.knobs.includes("rate=1.5"));
    assert.equal(readFileSync(ruLog, "utf8"), "Привет! Это проверка.");
    assert.equal(readFileSync(sileroTxtLog, "utf8"), "Прив+ет! +Это пров+ерка.");
    const args = JSON.parse(readFileSync(sileroArgsLog, "utf8")) as string[];
    assert.equal(args[args.indexOf("-p") + 1], "baya");
    assert.ok(args.includes("--cache-dir"));
    assert.ok(args.includes("--sample-rate"));

    // stress=on without ruaccent is a clear error
    await assert.rejects(
      () =>
        synthesizeSpeech(
          { text: "Привет", engine: "silero", stress: "on" },
          { outDir: ".tools/tts/out", sileroPython: fakeSileroPython, ruaccentPython: "/nonexistent/ruaccent-python", ruaccentScript: "/nonexistent/ruaccent.py" },
          dir,
          { PATH: "/nonexistent" },
        ),
      /Stress analysis \(ruaccent\) is required but unavailable/,
    );
  } finally {
    delete process.env.FAKE_RU_LOG;
    delete process.env.FAKE_SILERO_TXT;
    delete process.env.FAKE_SILERO_ARGS;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("synthesizeSpeech: espeak fallback works and gets yo-restored text without '+'", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-fallback-"));
  try {
    const bin = join(dir, ".tools", "tts", "bin");
    mkdirSync(bin, { recursive: true });
    const fakeRuaccent = join(bin, "fake-ruaccent-python.cjs");
    writeFileSync(
      fakeRuaccent,
      `#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => process.stdout.write("Прив+ет! +Это +ёлка."));`,
    );
    chmodSync(fakeRuaccent, 0o755);
    const fakeRuScript = join(bin, "ruaccent.py");
    writeFileSync(fakeRuScript, "# fake\n");
    const fakeEspeak = join(bin, "fake-espeak.cjs");
    writeFileSync(
      fakeEspeak,
      `#!/usr/bin/env node
const fs = require("fs");
const a = process.argv.slice(2);
const txt = a[a.indexOf("-f") + 1];
if (process.env.FAKE_ESPEAK_TXT) fs.writeFileSync(process.env.FAKE_ESPEAK_TXT, fs.readFileSync(txt, "utf8"));
const out = a[a.indexOf("-w") + 1];
${wavScriptBody()}
writeWav(out);`,
    );
    chmodSync(fakeEspeak, 0o755);
    const espeakTxt = join(dir, "espeak.txt");
    process.env.FAKE_ESPEAK_TXT = espeakTxt;
    const res = await synthesizeSpeech(
      { text: "Привет! Это ёлка.", engine: "espeak", stress: "on" },
      {
        outDir: ".tools/tts/out",
        espeakBin: fakeEspeak,
        ruaccentPython: fakeRuaccent,
        ruaccentScript: fakeRuScript,
        ruaccentCache: join(dir, "ru-cache"),
        ffmpegBin: "ffmpeg",
      },
      dir,
      { ...process.env, PATH: process.env.PATH ?? "" },
    );
    assert.equal(res.engine, "espeak");
    assert.equal(res.stress, "off");
    assert.ok(res.knobs.includes("ruaccent_yo=true"));
    assert.equal(readFileSync(espeakTxt, "utf8"), "Привет! Это ёлка.");

    // auto fallback: silero missing/fails -> espeak succeeds
    const resAuto = await synthesizeSpeech(
      { text: "Проверка", stress: "off" },
      {
        outDir: ".tools/tts/out",
        sileroScript: join(dir, "missing-silero.py"),
        espeakBin: fakeEspeak,
        ffmpegBin: "ffmpeg",
      },
      dir,
      { ...process.env, PATH: process.env.PATH ?? "" },
    );
    assert.equal(resAuto.engine, "espeak");
  } finally {
    delete process.env.FAKE_ESPEAK_TXT;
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
      JSON.stringify({
        silero_python: "/opt/silero-python",
        silero_script: join(dir, "silero_tts.py"),
        silero_cache: "/opt/silero-cache",
        ruaccent_python: "/opt/ruaccent-python",
        ruaccent_cache: "/opt/ruaccent-cache",
        espeak_bin: "/opt/espeak",
        ffmpeg_bin: "/opt/ffmpeg",
        out_dir: "/opt/out",
      }),
    );
    const loaded = loadInstalledPaths(dir);
    assert.equal(loaded.silero_python, "/opt/silero-python");
    const s = resolveTtsSettings({ text: "x" }, {}, dir, {});
    assert.equal(s.ttsRoot, ttsRoot);
    assert.equal(s.outDir, "/opt/out");
    assert.equal(s.sileroPython, "/opt/silero-python");
    assert.equal(s.sileroCacheDir, "/opt/silero-cache");
    assert.equal(s.ruaccentPython, "/opt/ruaccent-python");
    assert.equal(s.ruaccentCache, "/opt/ruaccent-cache");
    const help = spawnSync("python3", [join(import.meta.dirname, "..", "scripts", "install_tts.py"), "--help"], { encoding: "utf8" });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /Install local TTS stack/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
