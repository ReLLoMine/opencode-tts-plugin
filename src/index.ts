import { Plugin } from "@opencode/plugin";
import { synthesizeSpeech, type TtsPluginOptions, type TtsRequest } from "./core.ts";

/**
 * OpenCode plugin: local Russian text-to-speech synthesis to ogg/opus (not tied to Telegram).
 * Engine: Silero TTS v4_ru (CPU) with ruaccent stress/ё and native SSML support.
 * Tool tts_synthesize returns the generated .ogg path (default <project>/.tools/tts/out).
 */
export default Plugin.define({
  id: "opencode-tts-plugin",
  async setup(ctx) {
    const options = ((ctx.options ?? {}) as TtsPluginOptions) ?? {};
    const projectDir = ctx.location.directory;

    const tools = await ctx.tool.transform((editor) => {
      editor.namespace({
        name: "tts",
        description: "Local Russian TTS: Silero v4_ru (CPU) + ruaccent stress/ё + SSML -> ogg/opus",
      });
      editor.add({
        name: "synthesize",
        description:
          "Synthesize Russian speech locally to an ogg/opus file and return its path (default <project>/.tools/tts/out/tts_*.ogg). " +
          "Engine: Silero v4_ru (CPU) with ruaccent stress/ё preprocessing (stress/ruaccent auto|on|off); no fallback — " +
          "if Silero is unavailable a clear error is returned. Silero receives '+' stress marks directly; character/intonation " +
          "via ffmpeg (rubberband pitch/formant, atempo rate, volume gain, EQ resonance, libopus 32k). " +
          "Options: engine (auto|silero), voice (Silero aidar/baya/kseniya/eugene/random), " +
          "character/persona preset (neutral|cheerful|happy|calm|serious|strict|storyteller|narrator + Russian aliases; " +
          "explicit options override preset), rate/speed 0.25-4, pitch semitones -24..24, formant preserved|shifted, resonance " +
          "dB -12..12, volume 0.1-3 (ffmpeg volume filter), ssml (native Silero SSML via apply_tts(ssml_text=...): " +
          "<speak>, <prosody rate/pitch>, <break> etc.; auto-detected for <speak> prefix; ruaccent is applied to non-empty text nodes only (tags/attributes untouched) and '+' marks pass unchanged). " +
          "Configured by plugin options (outDir/toolsDir/sileroPython/sileroScript/sileroModel/sileroVoice/sileroCacheDir/" +
          "ruaccentPython/ruaccentScript/ruaccentCache/ffmpegBin/timeoutMs) or env TTS_* " +
          "(TTS_SILERO_*, TTS_RUACCENT_*, TTS_FFMPEG_BIN, TTS_STRESS, TTS_VOICE, TTS_SSML, ...). " +
          "Install dependencies with scripts/install_tts.py (.tools/tts).",
        input: {
          type: "object",
          properties: {
            text: { type: "string", description: "Text to speak (SSML when ssml=true or text starts with <speak>; sent to Silero as ssml_text)" },
            engine: {
              type: "string",
              enum: ["auto", "silero"],
              description: "Engine (default auto = silero v4_ru; only Silero is supported)",
            },
            voice: {
              type: "string",
              description: "Silero voice aidar/baya/kseniya/eugene/random",
            },
            character: {
              type: "string",
              description: "Voice character preset: neutral, cheerful/happy, calm, serious/strict, storyteller/narrator",
            },
            persona: { type: "string", description: "Alias for character" },
            rate: { type: "number", description: "Speed factor 0.25-4 (default 1; faster >1; silero via ffmpeg atempo)" },
            speed: { type: "number", description: "Alias for rate" },
            pitch: { type: "number", description: "Pitch shift in semitones -24..24 (ffmpeg rubberband/asetrate)" },
            formant: { type: "string", enum: ["preserved", "shifted"], description: "Formant mode for pitch shift (rubberband)" },
            resonance: { type: "number", description: "Resonance/body EQ at 300Hz in dB -12..12" },
            volume: { type: "number", description: "Volume multiplier 0.1-3 (ffmpeg volume filter)" },
            ssml: {
              type: "boolean",
              description:
                "Interpret text as SSML via Silero apply_tts(ssml_text=...): <speak>, <prosody rate/pitch>, <break> etc. Auto-detected for <speak> prefix; ruaccent is applied to non-empty text nodes only (tags/attributes untouched; stress off leaves text unchanged; existing '+' marks pass through)",
            },
            stress: {
              type: "string",
              enum: ["auto", "on", "off"],
              description: "Run ruaccent stress/ё analysis before synthesis (default auto: if installed)",
            },
            ruaccent: { type: "string", enum: ["auto", "on", "off"], description: "Alias for stress" },
          },
          required: ["text"],
          additionalProperties: false,
        },
        options: { namespace: "tts", codemode: true },
        execute: async (rawInput: any, context: any) => {
          const res = await synthesizeSpeech(
            (rawInput ?? {}) as TtsRequest,
            options,
            projectDir,
            process.env,
            { signal: context?.signal },
          );
          const lines = [
            `ogg: ${res.path}`,
            `engine: ${res.engine}:${res.voice}`,
            `stress: ${res.stress}`,
            ...(res.knobs.length ? [`knobs: ${res.knobs.join(", ")}`] : []),
            `bytes: ${res.bytes}`,
          ];
          return { content: lines.join("\n") };
        },
      });
    });

    return async () => {
      await tools.dispose().catch(() => undefined);
    };
  },
});
