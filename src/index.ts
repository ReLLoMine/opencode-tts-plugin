import { Plugin } from "@opencode/plugin";
import { synthesizeSpeech, type TtsPluginOptions, type TtsRequest } from "./core.ts";

/**
 * OpenCode plugin: local text-to-speech synthesis to ogg/opus (not tied to Telegram).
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
        description: "Local TTS: piper (Russian voices) / espeak-ng fallback -> ogg/opus, with voice character/intonation controls",
      });
      editor.add({
        name: "synthesize",
        description:
          "Synthesize speech locally to an ogg/opus file and return its path (default <project>/.tools/tts/out/tts_*.ogg). " +
          "Engines: piper (preferred, Russian models), espeak-ng/espeak fallback, or optional rhvoice/silero -> WAV -> ffmpeg " +
          "(rubberband pitch/formant, EQ resonance, libopus). Russian stress: stress/ruaccent auto|on|off — runs ruaccent " +
          "(restores ё and '+' stress marks) before synthesis: Silero and RHVoice accept '+' marks directly, piper converts " +
          "accented text to [[raw phonemes]] with corrected stress, espeak gets ё-restored text. Options: engine " +
          "(auto|piper|espeak-ng|espeak|rhvoice|silero), voice (piper model alias irina/denis/natasha/dmitri/ruslan or .onnx path; " +
          "espeak voice ru/ru+f3; RHVoice profile elena/irina/tatiana/aleksandr/anna; Silero voice aidar/baya/kseniya/eugene/random), " +
          "character/persona preset (neutral|cheerful|happy|calm|serious|strict|storyteller|narrator + Russian aliases; " +
          "explicit options override preset), rate/speed 0.25-4, pitch semitones -24..24, formant preserved|shifted, resonance " +
          "dB -12..12, piper: length_scale 0.25-4 (effective=length_scale/rate), noise_scale, noise_w, sentence_silence, speaker, " +
          "volume; espeak: espeak_pitch 0-99, espeak_range 0-99, ssml (-m). " +
          "Configured by plugin options (modelsDir/outDir/piperBin/piperModel/espeakBin/ffmpegBin/voice/...) or env " +
          "TTS_PIPER_* / TTS_ESPEAK_BIN / TTS_FFMPEG_BIN. Run scripts/install_tts.py to install dependencies into .tools/tts.",
        input: {
          type: "object",
          properties: {
            text: { type: "string", description: "Text to speak (SSML when espeak + ssml=true)" },
            engine: { type: "string", enum: ["auto", "piper", "espeak-ng", "espeak", "rhvoice", "silero"], description: "Engine (default auto: piper then espeak fallback)" },
            voice: { type: "string", description: "piper model alias irina/denis/natasha or .onnx path; or espeak voice (ru, ru+f3)" },
            character: { type: "string", description: "Voice character preset: neutral, cheerful/happy, calm, serious/strict, storyteller/narrator" },
            persona: { type: "string", description: "Alias for character" },
            speaker: { type: "number", description: "piper speaker id for multi-speaker models" },
            rate: { type: "number", description: "Speed factor 0.25-4 (default 1; faster >1)" },
            speed: { type: "number", description: "Alias for rate" },
            pitch: { type: "number", description: "Pitch shift in semitones -24..24 (ffmpeg rubberband/asetrate)" },
            formant: { type: "string", enum: ["preserved", "shifted"], description: "Formant mode for pitch shift (rubberband)" },
            resonance: { type: "number", description: "Resonance/body EQ at 300Hz in dB -12..12" },
            length_scale: { type: "number", description: "piper phoneme length scale 0.25-4 (effective = length_scale/rate)" },
            noise_scale: { type: "number", description: "piper generator noise scale 0-2" },
            noise_w: { type: "number", description: "piper phoneme width noise 0-2" },
            sentence_silence: { type: "number", description: "piper silence after each sentence in seconds 0-5" },
            volume: { type: "number", description: "Volume multiplier 0.1-3" },
            espeak_pitch: { type: "number", description: "espeak-ng native pitch 0-99" },
            espeak_range: { type: "number", description: "espeak-ng pitch range 0-99" },
            ssml: { type: "boolean", description: "Interpret text as SSML markup (espeak -m)" },
            stress: { type: "string", enum: ["auto", "on", "off"], description: "Run ruaccent stress/ё analysis before synthesis (default auto: if installed)" },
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
