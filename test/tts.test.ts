import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  DEFAULT_SILERO_MODEL,
  DEFAULT_SILERO_VOICE,
  DEFAULT_TIMEOUT_MS,
  PLUGIN_VERSION,
  TTS_CHARACTER_ALIASES,
  TTS_CHARACTER_PRESETS,
  buildFfmpegFilters,
  buildSileroArgs,
  defaultTtsRoot,
  discoverLocalBinary,
  findFileRecursive,
  loadInstalledPaths,
  resolveProjectPath,
  resolveTtsSettings,
  spawnCapture,
  splitSsmlTokens,
  synthesizeSpeech,
} from "../src/core.ts";

const NODE = process.execPath;
const REPO_ROOT = join(import.meta.dirname, "..");

function makeFakeBin(dir: string, name: string, cjsBody: string): string {
  mkdirSync(dir, { recursive: true });
  const script = join(dir, `${name}.cjs`);
  writeFileSync(script, cjsBody, "utf8");
  if (process.platform === "win32") {
    const cmd = join(dir, `${name}.cmd`);
    writeFileSync(cmd, `@echo off\r\n"${NODE}" "${script}" %*\r\n`, "utf8");
    return cmd;
  }
  const launcher = join(dir, name);
  writeFileSync(launcher, `#!/bin/sh\nexec "${NODE}" "${script}" "$@"\n`, "utf8");
  chmodSync(launcher, 0o755);
  return launcher;
}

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

const FAKE_FFMPEG_BODY = `const fs = require("fs");
const a = process.argv.slice(2);
if (process.env.FAKE_FFMPEG_LOG) fs.writeFileSync(process.env.FAKE_FFMPEG_LOG, JSON.stringify(a));
if (process.env.FAKE_FFMPEG_FAIL) { process.stderr.write("fake ffmpeg failure"); process.exit(1); }
fs.writeFileSync(a[a.length - 1], Buffer.concat([Buffer.from("OggS"), Buffer.alloc(256, 1)]));`;

const FAKE_SILERO_BODY = `const fs = require("fs");
const a = process.argv.slice(2);
const txt = a[a.indexOf("-i") + 1];
if (process.env.FAKE_SILERO_TXT) fs.writeFileSync(process.env.FAKE_SILERO_TXT, fs.readFileSync(txt, "utf8"));
if (process.env.FAKE_SILERO_ARGS) fs.writeFileSync(process.env.FAKE_SILERO_ARGS, JSON.stringify(a));
const out = a[a.indexOf("-o") + 1];
${wavScriptBody()}
writeWav(out);`;

function findFfmpegWithOpus(): string | undefined {
  const candidates = [process.env.TTS_TEST_FFMPEG, "ffmpeg"].filter(Boolean) as string[];
  for (const c of candidates) {
    try {
      const r = spawnSync(c, ["-hide_banner", "-encoders"], { encoding: "utf8" });
      if (r.status === 0 && /libopus/.test(`${r.stdout ?? ""}${r.stderr ?? ""}`)) return c;
    } catch {
      // try next
    }
  }
  return undefined;
}

function pythonCmd(): string[] | undefined {
  const candidates: string[][] = [];
  if (process.env.PYTHON) candidates.push([process.env.PYTHON]);
  candidates.push(["python3"], ["python"], ["py", "-3"]);
  for (const c of candidates) {
    try {
      const r = spawnSync(c[0], [...c.slice(1), "-c", "import sys; print(sys.version_info[0])"], { encoding: "utf8" });
      if (r.status === 0 && r.stdout.trim() === "3") return c;
    } catch {
      // try next
    }
  }
  return undefined;
}

test("tts core: character presets/aliases, constants and path helpers", () => {
  assert.ok(TTS_CHARACTER_PRESETS.cheerful);
  assert.equal(TTS_CHARACTER_ALIASES["весёлый"], "cheerful");
  assert.equal(TTS_CHARACTER_ALIASES.strict, "serious");
  assert.equal(TTS_CHARACTER_ALIASES["рассказчик"], "storyteller");
  assert.equal(resolveProjectPath("/p/Assistant", ".tools/tts/out"), "/p/Assistant/.tools/tts/out");
  assert.equal(resolveProjectPath("/p/Assistant", "/abs/out"), "/abs/out");
  assert.equal(defaultTtsRoot("/p/Assistant"), "/p/Assistant/.tools/tts");
  assert.equal(PLUGIN_VERSION, "0.2.0");
  assert.equal(DEFAULT_SILERO_MODEL, "v4_ru");
  assert.equal(DEFAULT_SILERO_VOICE, "aidar");
  assert.equal(DEFAULT_TIMEOUT_MS, 120_000);
});

test("tts core: settings, volume, SSML, Silero args and ffmpeg filters", () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-core-"));
  try {
    const auto = resolveTtsSettings({ text: "Привет" }, {}, dir, {});
    assert.equal(auto.engineOpt, "auto");
    assert.equal(auto.stressMode, "auto");
    assert.equal(auto.candidates.length, 1);
    assert.equal(auto.candidates[0].kind, "silero");
    assert.equal(auto.sileroVoice, "aidar");
    assert.equal(auto.sileroModel, "v4_ru");
    assert.equal(auto.timeoutMs, DEFAULT_TIMEOUT_MS);

    // non-finite/invalid timeout falls back; whitespace-only numbers are ignored
    assert.equal(resolveTtsSettings({ text: "x" }, { timeoutMs: Infinity }, dir, {}).timeoutMs, DEFAULT_TIMEOUT_MS);
    assert.equal(resolveTtsSettings({ text: "x" }, { timeoutMs: NaN }, dir, {}).timeoutMs, DEFAULT_TIMEOUT_MS);
    assert.equal(resolveTtsSettings({ text: "x" }, { timeoutMs: -5 }, dir, {}).timeoutMs, DEFAULT_TIMEOUT_MS);
    assert.equal(resolveTtsSettings({ text: "x" }, { timeoutMs: 400 }, dir, {}).timeoutMs, 1000);
    assert.equal(resolveTtsSettings({ text: "x" }, { timeoutMs: 5000 }, dir, {}).timeoutMs, 5000);
    assert.equal(resolveTtsSettings({ text: "x" }, {}, dir, { TTS_VOLUME: "   " }).volume, undefined);
    assert.equal(resolveTtsSettings({ text: "x", volume: "   " as any }, {}, dir, {}).volume, undefined);
    assert.equal(resolveTtsSettings({ text: "x" }, {}, dir, { TTS_VOLUME: "1.25" }).volume, 1.25);

    const s = resolveTtsSettings(
      { text: "Привет", voice: "baya", character: "cheerful", rate: 1.5, pitch: 2, formant: "preserved", resonance: 2, volume: 1.5 },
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
    assert.equal(buildSileroArgs(s, "/t", "/w").includes("--ssml"), false);
    const filters = buildFfmpegFilters(s, true);
    assert.match(filters, /rubberband=pitch=1\.122462:formant=preserved/);
    assert.match(filters, /volume=1\.5/);
    assert.match(filters, /atempo=1\.500000/);
    assert.match(filters, /equalizer=f=300:t=q:w=1\.2:g=2/);
    assert.match(buildFfmpegFilters(s, false), /asetrate=.*atempo=/);
    // volume=1 adds no filter
    const noVol = resolveTtsSettings({ text: "x" }, {}, dir, {});
    assert.doesNotMatch(buildFfmpegFilters(noVol, true), /volume=/);
    assert.throws(() => resolveTtsSettings({ text: "x", volume: 3.5 }, {}, dir, {}), /volume must be/);

    // stress modes
    assert.equal(resolveTtsSettings({ text: "x", stress: "on" }, {}, dir, {}).stressMode, "on");
    assert.equal(resolveTtsSettings({ text: "x", ruaccent: "off" }, {}, dir, {}).stressMode, "off");
    assert.equal(resolveTtsSettings({ text: "x", stress: false }, {}, dir, {}).stressMode, "off");
    assert.equal(resolveTtsSettings({ text: "x", stress: true }, {}, dir, {}).stressMode, "on");
    assert.throws(() => resolveTtsSettings({ text: "x", stress: "maybe" }, {}, dir, {}), /stress\/ruaccent must be/);

    // SSML: stays on Silero, keeps stress setting for text nodes, passes --ssml; no error for engine=silero
    const ssml = resolveTtsSettings({ text: "x", ssml: true, engine: "auto", stress: "on" }, {}, dir, {});
    assert.equal(ssml.ssml, true);
    assert.equal(ssml.stressMode, "on");
    assert.equal(ssml.candidates.length, 1);
    assert.equal(ssml.candidates[0].kind, "silero");
    assert.ok(buildSileroArgs(ssml, "/t", "/w").includes("--ssml"));
    const ssmlPrefix = resolveTtsSettings({ text: "<speak>Привет</speak>", engine: "auto" }, {}, dir, {});
    assert.equal(ssmlPrefix.ssml, true);
    assert.equal(ssmlPrefix.candidates[0].kind, "silero");
    assert.ok(buildSileroArgs(ssmlPrefix, "/t", "/w").includes("--ssml"));
    const ssmlExplicit = resolveTtsSettings({ text: "<speak>Привет</speak>", engine: "silero" }, {}, dir, {});
    assert.equal(ssmlExplicit.ssml, true);
    assert.equal(ssmlExplicit.candidates[0].kind, "silero");
    assert.equal(resolveTtsSettings({ text: "x", ssml: false, engine: "silero" }, {}, dir, {}).ssml, false);

    // validation
    assert.throws(() => resolveTtsSettings({ text: "  " }, {}, dir, {}), /text is required/);
    assert.throws(() => resolveTtsSettings({ text: "x", character: "nope" }, {}, dir, {}), /Unknown voice character/);
    assert.throws(() => resolveTtsSettings({ text: "x", formant: "bad" }, {}, dir, {}), /formant must be/);
    assert.throws(() => resolveTtsSettings({ text: "x", engine: "piper" }, {}, dir, {}), /engine must be "auto" or "silero"/);
    assert.throws(() => resolveTtsSettings({ text: "x", engine: "espeak" }, {}, dir, {}), /engine must be "auto" or "silero"/);
    assert.throws(() => resolveTtsSettings({ text: "x", pitch: 100 }, {}, dir, {}), /pitch must be/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tts core: precedence input > options > env > installed", () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-prec-"));
  try {
    const ttsRoot = join(dir, ".tools", "tts");
    mkdirSync(ttsRoot, { recursive: true });
    writeFileSync(
      join(ttsRoot, "tts_paths.json"),
      JSON.stringify({ out_dir: "/installed/out", silero_cache: "/installed/cache" }),
    );
    const env = {
      TTS_VOLUME: "2",
      TTS_VOICE: "kseniya",
      TTS_OUT_DIR: "/env/out",
      TTS_STRESS: "off",
      TTS_CHARACTER: "calm",
    };
    const options = {
      volume: 1.5,
      voice: "baya",
      outDir: "/opt/out",
      stress: "on",
      character: "cheerful",
      sileroCacheDir: "/opt/cache",
    };
    const both = resolveTtsSettings({ text: "x", volume: 0.5, voice: "eugene" }, options, dir, env);
    assert.equal(both.volume, 0.5);
    assert.equal(both.sileroVoice, "eugene");
    assert.equal(both.outDir, "/opt/out");
    assert.equal(both.stressMode, "on");
    assert.equal(both.characterName, "cheerful");
    assert.equal(both.sileroCacheDir, "/opt/cache");

    const opt = resolveTtsSettings({ text: "x" }, options, dir, env);
    assert.equal(opt.volume, 1.5);
    assert.equal(opt.sileroVoice, "baya");
    assert.equal(opt.outDir, "/opt/out");
    assert.equal(opt.stressMode, "on");
    assert.equal(opt.characterName, "cheerful");

    const fromEnv = resolveTtsSettings({ text: "x" }, {}, dir, env);
    assert.equal(fromEnv.volume, 2);
    assert.equal(fromEnv.sileroVoice, "kseniya");
    assert.equal(fromEnv.outDir, "/env/out");
    assert.equal(fromEnv.stressMode, "off");
    assert.equal(fromEnv.characterName, "calm");

    const installedOnly = resolveTtsSettings({ text: "x" }, {}, dir, {});
    assert.equal(installedOnly.outDir, "/installed/out");
    assert.equal(installedOnly.sileroCacheDir, "/installed/cache");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tts core: recursive/windows local ffmpeg discovery", () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-paths-"));
  try {
    const ttsRoot = join(dir, ".tools", "tts");
    const winFfmpeg = join(ttsRoot, "ffmpeg", "ffmpeg-7.1-essentials_build", "bin", "ffmpeg.exe");
    mkdirSync(join(winFfmpeg, ".."), { recursive: true });
    writeFileSync(winFfmpeg, "exe");
    assert.equal(discoverLocalBinary(ttsRoot, "ffmpeg", true), winFfmpeg);
    assert.equal(discoverLocalBinary(ttsRoot, "ffmpeg", false), undefined);
    assert.equal(findFileRecursive(join(ttsRoot, "ffmpeg"), ["ffmpeg.exe"]), winFfmpeg);

    // direct windows layout still works
    const directRoot = join(dir, "direct");
    const directExe = join(directRoot, "ffmpeg", "bin", "ffmpeg.exe");
    mkdirSync(join(directExe, ".."), { recursive: true });
    writeFileSync(directExe, "exe");
    assert.equal(discoverLocalBinary(directRoot, "ffmpeg", true), directExe);

    // unix nested layout and resolveTtsSettings auto-detection for current platform
    const name = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
    const nested = join(ttsRoot, "ffmpeg", "ffmpeg-7.1", "bin", name);
    mkdirSync(join(nested, ".."), { recursive: true });
    writeFileSync(nested, "bin");
    if (process.platform === "win32") {
      assert.equal(discoverLocalBinary(ttsRoot, "ffmpeg", true), nested);
    } else {
      assert.equal(discoverLocalBinary(ttsRoot, "ffmpeg", false), nested);
      assert.equal(findFileRecursive(join(ttsRoot, "ffmpeg"), ["ffmpeg"]), nested);
    }
    const s = resolveTtsSettings({ text: "x" }, {}, dir, {});
    assert.equal(s.ffmpegBin, nested);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tts core: splitSsmlTokens keeps tags/attributes/comments/CDATA verbatim", () => {
  const ssml =
    '<?xml version="1.0"?><speak version="1.1" attr="a>b">Привет <break time="200ms"/>' +
    '<prosody pitch="x-low">мир<!-- note --><![CDATA[x<y]]></prosody> елка</speak>';
  const tokens = splitSsmlTokens(ssml);
  assert.equal(tokens.map((t) => t.value).join(""), ssml);
  assert.deepEqual(
    tokens.filter((t) => t.kind === "markup").map((t) => t.value),
    [
      '<?xml version="1.0"?>',
      '<speak version="1.1" attr="a>b">',
      '<break time="200ms"/>',
      '<prosody pitch="x-low">',
      '<!-- note -->',
      "<![CDATA[x<y]]>",
      "</prosody>",
      "</speak>",
    ],
  );
  assert.deepEqual(
    tokens.filter((t) => t.kind === "text").map((t) => t.value),
    ["Привет ", "мир", " елка"],
  );
});

test("spawnCapture: stdout/stderr/stdin, ENOENT, EPIPE, timeout and abort settle on close", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-spawn-"));
  try {
    const echo = makeFakeBin(
      dir,
      "echo",
      `let input = ""; process.stdin.on("data", d => input += d); process.stdin.on("end", () => {
  process.stdout.write("OUT:" + input); process.stderr.write("ERR"); process.exitCode = 3;
});`,
    );
    const r = await spawnCapture(echo, [], "привет", 5000);
    assert.equal(r.code, 3);
    assert.equal(r.stdout, "OUT:привет");
    assert.equal(r.stderr, "ERR");
    assert.equal(r.error, undefined);

    // ENOENT fallback surfaces as error.code
    const enoent = await spawnCapture(join(dir, "definitely-missing-bin"), [], undefined, 5000);
    assert.equal(enoent.error?.code, "ENOENT");
    assert.equal(enoent.code, null);

    // EPIPE: child exits before reading large stdin; must settle without crashing
    const earlyExit = makeFakeBin(dir, "early-exit", "process.exit(0);");
    const epipe = await spawnCapture(earlyExit, [], "x".repeat(2_000_000), 5000);
    assert.equal(epipe.error, undefined);
    assert.equal(epipe.code, 0);

    // timeout: kills child and waits for close; child is gone when promise resolves
    const pidFile = join(dir, "timeout.pid");
    process.env.FAKE_RACE_PID_FILE = pidFile;
    const sleeper = makeFakeBin(
      dir,
      "sleeper",
      `const fs = require("fs");
if (process.env.FAKE_RACE_PID_FILE) fs.writeFileSync(process.env.FAKE_RACE_PID_FILE, String(process.pid));
setInterval(() => {}, 1000);`,
    );
    const timedOut = await spawnCapture(sleeper, [], undefined, 200);
    assert.equal(timedOut.error?.code, "ETIMEDOUT");
    assert.equal(timedOut.code, null);
    const pid = Number(readFileSync(pidFile, "utf8"));
    assert.ok(pid > 0);
    assert.throws(() => process.kill(pid, 0));

    // abort: kills child and propagates ABORT_ERR; child is gone after settlement
    const abortPidFile = join(dir, "abort.pid");
    process.env.FAKE_RACE_PID_FILE = abortPidFile;
    const ac = new AbortController();
    const pending = spawnCapture(sleeper, [], undefined, 5000, ac.signal);
    setTimeout(() => ac.abort(), 150);
    const aborted = await pending;
    assert.equal(aborted.error?.code, "ABORT_ERR");
    const abortPid = Number(readFileSync(abortPidFile, "utf8"));
    assert.throws(() => process.kill(abortPid, 0));

    // already-aborted signal never spawns
    const pre = new AbortController();
    pre.abort();
    const preRes = await spawnCapture(echo, [], "x", 5000, pre.signal);
    assert.equal(preRes.error?.code, "ABORT_ERR");
  } finally {
    delete process.env.FAKE_RACE_PID_FILE;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("synthesizeSpeech: Silero + ruaccent stress + real ffmpeg ogg under project .tools", async (t) => {
  const ffmpeg = findFfmpegWithOpus();
  if (!ffmpeg) {
    t.skip("ffmpeg with libopus not found");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "tts-stress-"));
  try {
    const bin = join(dir, ".tools", "tts", "bin");
    const fakeRuaccent = makeFakeBin(
      bin,
      "fake-ruaccent-python",
      `const fs = require("fs");
let input = ""; process.stdin.on("data", d => input += d); process.stdin.on("end", () => {
  if (process.env.FAKE_RU_LOG) fs.writeFileSync(process.env.FAKE_RU_LOG, input);
  process.stdout.write("Прив+ет! +Это пров+ерка.");
});`,
    );
    const fakeRuScript = join(bin, "ruaccent_text.py");
    writeFileSync(fakeRuScript, "# fake\n");
    const fakeSileroPython = makeFakeBin(bin, "fake-silero-python", FAKE_SILERO_BODY);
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
        ffmpegBin: ffmpeg,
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
    // temp txt/wav cleaned, only the ogg remains
    const files = readdirSync(join(dir, ".tools", "tts", "out"));
    assert.deepEqual(files, [res.path.split(/[\\/]/).pop()]);

    // stress=on without ruaccent is a clear error
    await assert.rejects(
      () =>
        synthesizeSpeech(
          { text: "Привет", engine: "silero", stress: "on" },
          {
            outDir: ".tools/tts/out",
            sileroPython: fakeSileroPython,
            ruaccentPython: "/nonexistent/ruaccent-python",
            ruaccentScript: "/nonexistent/ruaccent.py",
          },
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

test("synthesizeSpeech: Silero volume, ffmpeg failure cleanup, and no fallback error when Silero unavailable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-silero-only-"));
  try {
    const bin = join(dir, ".tools", "tts", "bin");
    const fakeSilero = makeFakeBin(bin, "fake-silero", FAKE_SILERO_BODY);
    const dummySileroScript = join(bin, "silero_tts.py");
    writeFileSync(dummySileroScript, "# fake\n");
    const fakeFfmpeg = makeFakeBin(bin, "fake-ffmpeg", FAKE_FFMPEG_BODY);

    // silero volume reaches ffmpeg -af volume=... and cleans up temp files
    const ffLog = join(dir, "ffmpeg_args.json");
    process.env.FAKE_FFMPEG_LOG = ffLog;
    const outDir = join(dir, "out-vol");
    const resVol = await synthesizeSpeech(
      { text: "Проверка", engine: "silero", stress: "off", volume: 1.5 },
      {
        outDir,
        sileroPython: fakeSilero,
        sileroScript: dummySileroScript,
        ffmpegBin: fakeFfmpeg,
      },
      dir,
      {},
    );
    assert.equal(resVol.engine, "silero");
    assert.ok(resVol.knobs.includes("volume=1.5"));
    const ffArgs = JSON.parse(readFileSync(ffLog, "utf8")) as string[];
    assert.equal(ffArgs[ffArgs.indexOf("-af") + 1], "volume=1.5");
    assert.deepEqual(readdirSync(outDir), [resVol.path.split(/[\\/]/).pop()]);

    // ffmpeg failure cleans temp txt/wav/ogg and reports error
    process.env.FAKE_FFMPEG_FAIL = "1";
    const failDir = join(dir, "out-fail");
    await assert.rejects(
      () =>
        synthesizeSpeech(
          { text: "Проверка", engine: "silero", stress: "off" },
          { outDir: failDir, sileroPython: fakeSilero, sileroScript: dummySileroScript, ffmpegBin: fakeFfmpeg },
          dir,
          {},
        ),
      /ffmpeg failed to convert/,
    );
    assert.deepEqual(readdirSync(failDir), []);
    delete process.env.FAKE_FFMPEG_FAIL;

    // no espeak fallback: missing Silero script / binary => clear error
    const noDir = join(dir, "out-missing");
    await assert.rejects(
      () =>
        synthesizeSpeech(
          { text: "Проверка", engine: "auto", stress: "off" },
          { outDir: noDir, sileroScript: join(dir, "missing-silero.py"), ffmpegBin: fakeFfmpeg },
          dir,
          {},
        ),
      /Local TTS is unavailable \(silero\): silero: script not found/,
    );
    await assert.rejects(
      () =>
        synthesizeSpeech(
          { text: "Проверка", engine: "auto", stress: "off" },
          { outDir: noDir, sileroPython: join(dir, "missing-python"), sileroScript: dummySileroScript, ffmpegBin: fakeFfmpeg },
          dir,
          {},
        ),
      /Local TTS is unavailable \(silero\): .*missing-python: not found/,
    );
    assert.deepEqual(existsSync(noDir) ? readdirSync(noDir) : [], []);
  } finally {
    delete process.env.FAKE_FFMPEG_LOG;
    delete process.env.FAKE_FFMPEG_FAIL;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("synthesizeSpeech: SSML applies ruaccent to text nodes only (tags/break/nested intact), respects stress off", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-ssml-"));
  try {
    const bin = join(dir, ".tools", "tts", "bin");
    const fakeRuaccent = makeFakeBin(
      bin,
      "fake-ruaccent-python",
      `const fs = require("fs");
let input = ""; process.stdin.on("data", d => input += d); process.stdin.on("end", () => {
  if (process.env.FAKE_RU_LOG) fs.appendFileSync(process.env.FAKE_RU_LOG, JSON.stringify(input) + "\\n");
  if (process.env.FAKE_RU_FAIL) { process.stderr.write("mock ruaccent failure"); process.exit(1); }
  const out = input
    .replace("Я запрещаю вам ср+ать.", "Я запрещ+аю вам ср+ать.")
    .replace("Привет", "Прив+ет")
    .replace("мир", "м+ир")
    .replace("елка", "ёлка");
  process.stdout.write(out);
});`,
    );
    const fakeRuScript = join(bin, "ruaccent.py");
    writeFileSync(fakeRuScript, "# fake\n");
    const fakeFfmpeg = makeFakeBin(bin, "fake-ffmpeg", FAKE_FFMPEG_BODY);
    const fakeSilero = makeFakeBin(bin, "fake-silero", FAKE_SILERO_BODY);
    const dummySileroScript = join(bin, "silero_tts.py");
    writeFileSync(dummySileroScript, "# fake\n");
    const ruLog = join(dir, "ru.log");
    const sileroTxt = join(dir, "silero.txt");
    const sileroArgsLog = join(dir, "silero_args.json");
    process.env.FAKE_RU_LOG = ruLog;
    process.env.FAKE_SILERO_TXT = sileroTxt;
    process.env.FAKE_SILERO_ARGS = sileroArgsLog;
    const opts = {
      outDir: ".tools/tts/out",
      sileroPython: fakeSilero,
      sileroScript: dummySileroScript,
      ruaccentPython: fakeRuaccent,
      ruaccentScript: fakeRuScript,
      ruaccentCache: join(dir, "ru-cache"),
      ffmpegBin: fakeFfmpeg,
    };
    const ssmlText =
      '<speak>Привет <break time="200ms"/> мир<break strength="strong"/>' +
      '<prosody pitch="x-low" rate="slow"> Я запрещаю вам ср+ать.</prosody> елка</speak>';
    const expected =
      '<speak>Прив+ет <break time="200ms"/> м+ир<break strength="strong"/>' +
      '<prosody pitch="x-low" rate="slow"> Я запрещ+аю вам ср+ать.</prosody> ёлка</speak>';

    const res = await synthesizeSpeech({ text: ssmlText, stress: "auto" }, opts, dir, {});
    assert.equal(res.engine, "silero");
    assert.equal(res.stress, "ruaccent");
    assert.ok(res.knobs.includes("stress=ruaccent"));
    assert.ok(res.knobs.includes("ssml"));
    assert.ok(res.knobs.includes("silero_model=v4_ru"));
    assert.equal(readFileSync(sileroTxt, "utf8"), expected);
    const args = JSON.parse(readFileSync(sileroArgsLog, "utf8")) as string[];
    assert.ok(args.includes("--ssml"));
    const seen = readFileSync(ruLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(seen, ["Привет", "мир", "Я запрещаю вам ср+ать.", "елка"]);
    assert.ok(expected.includes('<break time="200ms"/>'));
    assert.ok(expected.includes('<break strength="strong"/>'));
    assert.ok(expected.includes('<prosody pitch="x-low" rate="slow">'));

    // stress off -> ruaccent is not called and SSML stays unchanged
    rmSync(ruLog, { force: true });
    const resOff = await synthesizeSpeech({ text: ssmlText, stress: "off" }, opts, dir, {});
    assert.equal(resOff.stress, "off");
    assert.equal(existsSync(ruLog), false, "ruaccent must not run when stress=off");
    assert.equal(readFileSync(sileroTxt, "utf8"), ssmlText);
    assert.ok(resOff.knobs.includes("ssml"));
    assert.equal(resOff.knobs.includes("stress=ruaccent"), false);

    // stress=on with unavailable ruaccent -> clear error
    await assert.rejects(
      () =>
        synthesizeSpeech(
          { text: ssmlText, stress: "on" },
          { ...opts, ruaccentPython: "/nonexistent/ru", ruaccentScript: "/nonexistent/ru.py" },
          dir,
          {},
        ),
      /Stress analysis \(ruaccent\) is required but unavailable/,
    );
    // stress=auto with unavailable ruaccent -> unchanged SSML is still synthesized, stress off
    const resNoRu = await synthesizeSpeech(
      { text: ssmlText, stress: "auto" },
      { ...opts, ruaccentPython: "/nonexistent/ru", ruaccentScript: "/nonexistent/ru.py" },
      dir,
      {},
    );
    assert.equal(resNoRu.engine, "silero");
    assert.equal(resNoRu.stress, "off");
    assert.equal(readFileSync(sileroTxt, "utf8"), ssmlText);

    // ruaccent failure: auto keeps original; on throws
    process.env.FAKE_RU_FAIL = "1";
    const resRuFail = await synthesizeSpeech({ text: ssmlText, stress: "auto" }, opts, dir, {});
    assert.equal(resRuFail.stress, "off");
    assert.equal(readFileSync(sileroTxt, "utf8"), ssmlText);
    await assert.rejects(
      () => synthesizeSpeech({ text: ssmlText, stress: "on" }, opts, dir, {}),
      /ruaccent failed: mock ruaccent failure/,
    );
    delete process.env.FAKE_RU_FAIL;

    // explicit ssml=true with <speak>-free text also accents text nodes and uses --ssml
    const res2 = await synthesizeSpeech({ text: "Простой <emphasis>текст</emphasis>", ssml: true }, opts, dir, {});
    assert.equal(res2.engine, "silero");
    assert.ok(res2.knobs.includes("ssml"));
    assert.ok((JSON.parse(readFileSync(sileroArgsLog, "utf8")) as string[]).includes("--ssml"));

    // explicit engine=silero + owner's <speak> works and accents the text node
    const owner = '<speak><prosody pitch="x-low" rate="slow">Я запрещаю вам ср+ать.</prosody></speak>';
    const res3 = await synthesizeSpeech({ text: owner, engine: "silero" }, opts, dir, {});
    assert.equal(res3.engine, "silero");
    assert.ok(res3.knobs.includes("stress=ruaccent"));
    assert.equal(
      readFileSync(sileroTxt, "utf8"),
      '<speak><prosody pitch="x-low" rate="slow">Я запрещ+аю вам ср+ать.</prosody></speak>',
    );
  } finally {
    delete process.env.FAKE_RU_LOG;
    delete process.env.FAKE_RU_FAIL;
    delete process.env.FAKE_SILERO_TXT;
    delete process.env.FAKE_SILERO_ARGS;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("synthesizeSpeech: abort and timeout propagate cleanly and cleanup temp files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tts-abort-"));
  try {
    const bin = join(dir, ".tools", "tts", "bin");
    const hangingRu = makeFakeBin(bin, "hanging-ruaccent", "setInterval(() => {}, 1000);");
    const fakeRuScript = join(bin, "ruaccent.py");
    writeFileSync(fakeRuScript, "# fake\n");
    const fakeSilero = makeFakeBin(bin, "fake-silero", FAKE_SILERO_BODY);
    const dummySileroScript = join(bin, "silero_tts.py");
    writeFileSync(dummySileroScript, "# fake\n");
    const fakeFfmpeg = makeFakeBin(bin, "fake-ffmpeg", FAKE_FFMPEG_BODY);
    const outDir = join(dir, "out");
    const opts = {
      outDir,
      sileroPython: fakeSilero,
      sileroScript: dummySileroScript,
      ruaccentPython: hangingRu,
      ruaccentScript: fakeRuScript,
      ffmpegBin: fakeFfmpeg,
    };

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 150);
    await assert.rejects(
      () =>
        synthesizeSpeech(
          { text: "Привет", engine: "silero", stress: "on", ssml: false },
          { ...opts, timeoutMs: 5000 },
          dir,
          {},
          { signal: ac.signal },
        ),
      (err: any) => err?.code === "ABORT_ERR" && /aborted/.test(String(err?.message)),
    );
    assert.deepEqual(existsSync(outDir) ? readdirSync(outDir) : [], []);

    // timeout propagates as ruaccent timeout (timeoutMs min 1000)
    await assert.rejects(
      () =>
        synthesizeSpeech(
          { text: "Привет", engine: "silero", stress: "on" },
          { ...opts, timeoutMs: 1000 },
          dir,
          {},
        ),
      /ruaccent failed: timeout/,
    );
    assert.deepEqual(existsSync(outDir) ? readdirSync(outDir) : [], []);
  } finally {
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

    const py = pythonCmd();
    if (!py) {
      return;
    }
    const help = spawnSync(py[0], [...py.slice(1), join(REPO_ROOT, "scripts", "install_tts.py"), "--help"], {
      encoding: "utf8",
    });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /Install local TTS stack/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installer/python scripts: path discovery, zip-slip/tar checks, pip order, pinned silero, ruaccent stdout", (t) => {
  const py = pythonCmd();
  if (!py) {
    t.skip("python3 not found");
    return;
  }
  const r = spawnSync(py[0], [...py.slice(1), join(REPO_ROOT, "test", "test_installer.py")], {
    encoding: "utf8",
    env: { ...process.env, PYTHONPATH: join(REPO_ROOT, "scripts") },
  });
  assert.equal(r.status, 0, `python installer tests failed:\n${r.stdout}\n${r.stderr}`);
});

test("version and Node engine requirements are synced across repo", () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  assert.equal(pkg.version, "0.2.0");
  assert.equal(pkg.engines?.node, ">=22.7.0");
  const installer = readFileSync(join(REPO_ROOT, "scripts", "install_tts.py"), "utf8");
  assert.match(installer, /VERSION = "0\.2\.0"/);
  const readme = readFileSync(join(REPO_ROOT, "README.md"), "utf8");
  assert.match(readme, /Node\.js ≥ 22\.7/);
  assert.match(readme, /TTS_SILERO_VOICE/);
  assert.doesNotMatch(readme, /Node\.js ≥ 20\/24/);
  assert.doesNotMatch(readme, /espeak/i);
  const example = readFileSync(join(REPO_ROOT, "examples", "opencode.jsonc"), "utf8");
  assert.doesNotMatch(example, /espeak/i);
  const pkgDesc = String(pkg.description ?? "");
  assert.doesNotMatch(pkgDesc, /espeak/i);
});
