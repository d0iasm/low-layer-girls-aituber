import { GoogleGenAI } from "@google/genai";

export const TRANSCRIBE_SAMPLE_RATE = 16_000;
export const DEFAULT_GEMINI_MODEL = "gemini-transcribe-1";
export const DEFAULT_GEMINI_LANGUAGE_CODES = ["ja-JP"] as const;
const TRANSCRIBE_TIMEOUT_MS = 30_000;
const DOWNSAMPLE_FACTOR = 3;
const BYTES_PER_SAMPLE = 2;
const WAV_HEADER_BYTES = 44;

export interface TranscribeInteractionParams {
  model: string;
  store: false;
  input: Array<{
    type: "audio";
    mime_type: "audio/wav";
    data: string;
  }>;
  generation_config?: {
    transcription_config: {
      language_codes: string[];
    };
  };
}

export interface TranscribeInteractionOptions {
  signal?: AbortSignal;
}

export type CreateTranscriptionInteraction = (
  params: TranscribeInteractionParams,
  options?: TranscribeInteractionOptions,
) => Promise<{ output_text?: string | undefined }>;

export interface GeminiTranscriberOptions {
  apiKey: string;
  model: string;
  languageCodes: string[];
  createInteraction?: CreateTranscriptionInteraction;
}

export interface GeminiTranscriber {
  transcribe(pcm48kMono: Buffer, signal?: AbortSignal): Promise<string>;
}

export function downsample48kTo16kPcm16(pcm48kMono: Buffer): Buffer {
  const inputSamples = Math.floor(pcm48kMono.length / BYTES_PER_SAMPLE);
  const outputSamples = Math.floor(inputSamples / DOWNSAMPLE_FACTOR);
  const output = Buffer.allocUnsafe(outputSamples * BYTES_PER_SAMPLE);

  for (let i = 0; i < outputSamples; i += 1) {
    const baseOffset = i * DOWNSAMPLE_FACTOR * BYTES_PER_SAMPLE;
    const s0 = pcm48kMono.readInt16LE(baseOffset);
    const s1 = pcm48kMono.readInt16LE(baseOffset + 2);
    const s2 = pcm48kMono.readInt16LE(baseOffset + 4);
    output.writeInt16LE(Math.round((s0 + s1 + s2) / DOWNSAMPLE_FACTOR), i * BYTES_PER_SAMPLE);
  }

  return output;
}

export function encodeWavPcm16(pcm: Buffer, sampleRate: number, channels = 1): Buffer {
  const blockAlign = channels * BYTES_PER_SAMPLE;
  const byteRate = sampleRate * blockAlign;
  const buffer = Buffer.allocUnsafe(WAV_HEADER_BYTES + pcm.length);

  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + pcm.length, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(pcm.length, 40);
  pcm.copy(buffer, WAV_HEADER_BYTES);

  return buffer;
}

export function normalizeTranscript(raw: string | undefined): string {
  if (!raw) {
    return "";
  }
  return raw.replace(/\s+/g, " ").trim();
}

export function createGeminiTranscriber(options: GeminiTranscriberOptions): GeminiTranscriber {
  const createInteraction: CreateTranscriptionInteraction =
    options.createInteraction ??
    (() => {
      const ai = new GoogleGenAI({
        apiKey: options.apiKey,
        httpOptions: { apiVersion: "v1beta" },
      });
      return (params, requestOptions) => ai.interactions.create(params, requestOptions);
    })();

  return {
    async transcribe(pcm48kMono: Buffer, signal?: AbortSignal): Promise<string> {
      const pcm16k = downsample48kTo16kPcm16(pcm48kMono);
      if (pcm16k.length === 0) {
        return "";
      }

      const wav = encodeWavPcm16(pcm16k, TRANSCRIBE_SAMPLE_RATE, 1);
      const params: TranscribeInteractionParams = {
        model: options.model,
        store: false,
        input: [
          {
            type: "audio",
            mime_type: "audio/wav",
            data: wav.toString("base64"),
          },
        ],
      };
      if (options.languageCodes.length > 0) {
        params.generation_config = {
          transcription_config: {
            language_codes: options.languageCodes,
          },
        };
      }

      const timeoutSignal = AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS);
      const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      const response = await createInteraction(params, { signal: requestSignal });
      return normalizeTranscript(response.output_text);
    },
  };
}
