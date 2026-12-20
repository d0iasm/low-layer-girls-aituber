import { Readable } from "node:stream";
import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  createAudioPlayer,
  createAudioResource,
  type AudioPlayerState,
  type VoiceConnection,
} from "@discordjs/voice";
import { GoogleGenAI } from "@google/genai";

export const DEFAULT_GEMINI_TTS_MODEL = "gemini-3.8-flash-lite-tts";
export const DEFAULT_GEMINI_TTS_VOICE = "Kore";
export const DEFAULT_TTS_SAMPLE_RATE = 24_000;
export const DISCORD_OUTPUT_SAMPLE_RATE = 48_000;
export const DISCORD_OUTPUT_CHANNELS = 2;
export const DISCORD_OUTPUT_FRAME_SAMPLES = 960;
const BYTES_PER_SAMPLE = 2;
export const DISCORD_OUTPUT_FRAME_BYTES =
  DISCORD_OUTPUT_FRAME_SAMPLES * DISCORD_OUTPUT_CHANNELS * BYTES_PER_SAMPLE;
const TTS_TIMEOUT_MS = 30_000;

export interface Pcm16Audio {
  pcm: Buffer;
  sampleRate: number;
  channels: number;
}

export interface SpeechInteractionParams {
  model: string;
  store: false;
  input: Array<{
    type: "user_input";
    content: Array<{
      type: "text";
      text: string;
    }>;
  }>;
  response_format: {
    type: "audio";
    mime_type: "audio/wav";
  };
  generation_config: {
    speech_config: Array<{
      voice: string;
    }>;
  };
}

export type CreateSpeechInteraction = (
  params: SpeechInteractionParams,
  options?: { signal?: AbortSignal },
) => Promise<{
  output_audio?:
    | {
        data?: string | undefined;
        mime_type?: string | undefined;
        sample_rate?: number | undefined;
        channels?: number | undefined;
      }
    | undefined;
}>;

export interface GeminiSpeechSynthesizerOptions {
  apiKey: string;
  model: string;
  voice: string;
  createInteraction?: CreateSpeechInteraction;
}

export interface SpeechSynthesizer {
  synthesize(text: string, signal?: AbortSignal): Promise<Buffer>;
}

export type ReplyDropReason = "superseded" | "busy-timeout";

export interface VoiceSpeakerOptions {
  synthesizer: SpeechSynthesizer;
  playPcm: (pcm48kStereo: Buffer, signal: AbortSignal) => Promise<void>;
  waitForFloor?: (signal: AbortSignal) => Promise<boolean>;
  stopPlayback?: () => void;
  onStart?: (text: string, durationSeconds: number) => void;
  onPlaybackEnd?: (interrupted: boolean) => void;
  onDrop?: (text: string, reason: ReplyDropReason) => void;
  onIdle?: () => void;
  onError: (error: unknown) => void;
}

export interface VoiceSpeaker {
  speak(text: string): void;
  cancelPending(): void;
  interrupt(): boolean;
  isBusy(): boolean;
  stop(): void;
}

function clampInt16(value: number): number {
  if (value > 32_767) {
    return 32_767;
  }
  if (value < -32_768) {
    return -32_768;
  }
  return value;
}

export function extractPcm16FromAudio(
  bytes: Buffer,
  fallbackSampleRate = DEFAULT_TTS_SAMPLE_RATE,
  fallbackChannels = 1,
): Pcm16Audio {
  const isWav =
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WAVE";
  if (!isWav) {
    return { pcm: bytes, sampleRate: fallbackSampleRate, channels: fallbackChannels };
  }

  let sampleRate = fallbackSampleRate;
  let channels = fallbackChannels;
  let bitsPerSample = 16;
  let audioFormat = 1;
  let dataChunk: Buffer | null = null;
  let offset = 12;

  while (offset + 8 <= bytes.length) {
    const chunkId = bytes.toString("ascii", offset, offset + 4);
    const chunkSize = bytes.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(dataStart + chunkSize, bytes.length);

    if (chunkId === "fmt " && dataEnd - dataStart >= 16) {
      audioFormat = bytes.readUInt16LE(dataStart);
      channels = bytes.readUInt16LE(dataStart + 2);
      sampleRate = bytes.readUInt32LE(dataStart + 4);
      bitsPerSample = bytes.readUInt16LE(dataStart + 14);
    } else if (chunkId === "data") {
      dataChunk = bytes.subarray(dataStart, dataEnd);
      break;
    }

    offset = dataStart + chunkSize + (chunkSize % 2);
  }

  if (!dataChunk) {
    throw new Error("WAV audio response did not contain a data chunk.");
  }
  if (audioFormat !== 1 || bitsPerSample !== 16) {
    throw new Error(`Unsupported WAV format (format=${audioFormat}, bits=${bitsPerSample}).`);
  }
  if (sampleRate <= 0 || channels <= 0) {
    throw new Error(`Invalid WAV audio metadata (rate=${sampleRate}, channels=${channels}).`);
  }

  return { pcm: dataChunk, sampleRate, channels };
}

export function resamplePcm16To48kStereo(audio: Pcm16Audio): Buffer {
  const inputFrameBytes = audio.channels * BYTES_PER_SAMPLE;
  const inputFrames = Math.floor(audio.pcm.length / inputFrameBytes);
  if (inputFrames === 0) {
    return Buffer.alloc(0);
  }

  const rawOutputFrames =
    audio.sampleRate === DISCORD_OUTPUT_SAMPLE_RATE
      ? inputFrames
      : Math.max(1, Math.round((inputFrames * DISCORD_OUTPUT_SAMPLE_RATE) / audio.sampleRate));
  const paddedOutputFrames =
    Math.ceil(rawOutputFrames / DISCORD_OUTPUT_FRAME_SAMPLES) * DISCORD_OUTPUT_FRAME_SAMPLES;
  const output = Buffer.alloc(
    paddedOutputFrames * DISCORD_OUTPUT_CHANNELS * BYTES_PER_SAMPLE,
  );

  const readSample = (frameIndex: number, channel: number): number =>
    audio.pcm.readInt16LE(frameIndex * inputFrameBytes + channel * BYTES_PER_SAMPLE);

  for (let i = 0; i < rawOutputFrames; i += 1) {
    const srcPos = (i * audio.sampleRate) / DISCORD_OUTPUT_SAMPLE_RATE;
    const idx0 = Math.min(Math.floor(srcPos), inputFrames - 1);
    const idx1 = Math.min(idx0 + 1, inputFrames - 1);
    const frac = srcPos - idx0;

    const left = clampInt16(
      Math.round(readSample(idx0, 0) * (1 - frac) + readSample(idx1, 0) * frac),
    );
    const right =
      audio.channels >= 2
        ? clampInt16(Math.round(readSample(idx0, 1) * (1 - frac) + readSample(idx1, 1) * frac))
        : left;

    const outOffset = i * 4;
    output.writeInt16LE(left, outOffset);
    output.writeInt16LE(right, outOffset + 2);
  }

  return output;
}

export function createGeminiSpeechSynthesizer(
  options: GeminiSpeechSynthesizerOptions,
): SpeechSynthesizer {
  const createInteraction: CreateSpeechInteraction =
    options.createInteraction ??
    (() => {
      const ai = new GoogleGenAI({
        apiKey: options.apiKey,
        httpOptions: { apiVersion: "v1beta" },
      });
      return (params, requestOptions) => ai.interactions.create(params, requestOptions);
    })();

  return {
    async synthesize(text: string, signal?: AbortSignal): Promise<Buffer> {
      const trimmed = text.trim();
      if (trimmed === "") {
        return Buffer.alloc(0);
      }

      const timeoutSignal = AbortSignal.timeout(TTS_TIMEOUT_MS);
      const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      const response = await createInteraction(
        {
          model: options.model,
          store: false,
          input: [
            {
              type: "user_input",
              content: [{ type: "text", text: trimmed }],
            },
          ],
          response_format: {
            type: "audio",
            mime_type: "audio/wav",
          },
          generation_config: {
            speech_config: [{ voice: options.voice }],
          },
        },
        { signal: requestSignal },
      );

      const encoded = response.output_audio?.data;
      if (!encoded) {
        throw new Error("TTS response did not include audio data.");
      }

      const rawBytes = Buffer.from(encoded, "base64");
      const audio = extractPcm16FromAudio(
        rawBytes,
        response.output_audio?.sample_rate ?? DEFAULT_TTS_SAMPLE_RATE,
        response.output_audio?.channels ?? 1,
      );
      return resamplePcm16To48kStereo(audio);
    },
  };
}

export function createVoiceSpeaker(options: VoiceSpeakerOptions): VoiceSpeaker {
  const sessionAbort = new AbortController();
  const bytesPerSecond =
    DISCORD_OUTPUT_SAMPLE_RATE * DISCORD_OUTPUT_CHANNELS * BYTES_PER_SAMPLE;
  let phase: "idle" | "preparing" | "playing" = "idle";
  let queuedText: string | null = null;
  let prepareAbort: AbortController | null = null;
  let playAbort: AbortController | null = null;
  let stopped = false;

  const drain = async (): Promise<void> => {
    if (phase !== "idle" || stopped) {
      return;
    }
    try {
      while (!stopped && queuedText !== null) {
        const nextText = queuedText;
        queuedText = null;
        phase = "preparing";
        const attemptAbort = new AbortController();
        prepareAbort = attemptAbort;
        const prepareSignal = AbortSignal.any([sessionAbort.signal, attemptAbort.signal]);
        let pcm: Buffer;

        try {
          pcm = await options.synthesizer.synthesize(nextText, prepareSignal);
        } catch (error: unknown) {
          prepareAbort = null;
          if (stopped || sessionAbort.signal.aborted) {
            return;
          }
          if (attemptAbort.signal.aborted) {
            options.onDrop?.(nextText, "superseded");
            continue;
          }
          options.onError(error);
          continue;
        }

        if (stopped || sessionAbort.signal.aborted) {
          prepareAbort = null;
          return;
        }
        if (attemptAbort.signal.aborted) {
          prepareAbort = null;
          options.onDrop?.(nextText, "superseded");
          continue;
        }
        if (pcm.length === 0) {
          prepareAbort = null;
          continue;
        }

        if (options.waitForFloor) {
          const acquired = await options.waitForFloor(prepareSignal);
          if (stopped || sessionAbort.signal.aborted) {
            prepareAbort = null;
            return;
          }
          if (attemptAbort.signal.aborted) {
            prepareAbort = null;
            options.onDrop?.(nextText, "superseded");
            continue;
          }
          if (!acquired) {
            prepareAbort = null;
            options.onDrop?.(nextText, "busy-timeout");
            continue;
          }
        }

        prepareAbort = null;
        phase = "playing";
        const currentPlayAbort = new AbortController();
        playAbort = currentPlayAbort;
        const playSignal = AbortSignal.any([sessionAbort.signal, currentPlayAbort.signal]);
        let interrupted = false;

        try {
          options.onStart?.(nextText, pcm.length / bytesPerSecond);
          await options.playPcm(pcm, playSignal);
          interrupted = currentPlayAbort.signal.aborted;
        } catch (error: unknown) {
          if (stopped || sessionAbort.signal.aborted) {
            return;
          }
          if (currentPlayAbort.signal.aborted) {
            interrupted = true;
          } else {
            options.onError(error);
          }
        } finally {
          playAbort = null;
          options.onPlaybackEnd?.(interrupted);
        }
      }
    } finally {
      prepareAbort = null;
      playAbort = null;
      phase = "idle";
      if (!stopped && queuedText !== null) {
        void drain();
      } else if (!stopped) {
        options.onIdle?.();
      }
    }
  };

  return {
    speak(text: string): void {
      const trimmed = text.trim();
      if (stopped || trimmed === "") {
        return;
      }
      // Keep only the latest pending reply so old messages never pile up.
      queuedText = trimmed;
      void drain();
    },
    cancelPending(): void {
      queuedText = null;
      if (phase === "preparing" && prepareAbort && !prepareAbort.signal.aborted) {
        prepareAbort.abort("superseded");
      }
    },
    interrupt(): boolean {
      if (phase !== "playing" || !playAbort || playAbort.signal.aborted) {
        return false;
      }
      playAbort.abort("barge-in");
      options.stopPlayback?.();
      return true;
    },
    isBusy(): boolean {
      return phase !== "idle" || queuedText !== null;
    },
    stop(): void {
      if (stopped) {
        return;
      }
      stopped = true;
      queuedText = null;
      sessionAbort.abort("stopped");
      options.stopPlayback?.();
    },
  };
}

export interface DiscordAudioPlayback {
  playPcm(pcm48kStereo: Buffer, signal: AbortSignal): Promise<void>;
  stop(): void;
  dispose(): void;
}

export function createDiscordAudioPlayback(
  connection: VoiceConnection,
  onBackgroundError: (error: Error) => void,
): DiscordAudioPlayback {
  const player = createAudioPlayer({
    behaviors: {
      noSubscriber: NoSubscriberBehavior.Stop,
    },
  });
  const subscription = connection.subscribe(player);
  let activeErrorHandler: ((error: Error) => void) | null = null;

  player.on("error", (error) => {
    if (activeErrorHandler) {
      const handler = activeErrorHandler;
      activeErrorHandler = null;
      handler(error);
    } else {
      onBackgroundError(error);
    }
  });

  return {
    playPcm(pcm48kStereo: Buffer, signal: AbortSignal): Promise<void> {
      if (signal.aborted || pcm48kStereo.length === 0) {
        return Promise.resolve();
      }

      return new Promise<void>((resolve, reject) => {
        let settled = false;

        const cleanup = (): void => {
          player.off("stateChange", onStateChange);
          signal.removeEventListener("abort", onAbort);
          if (activeErrorHandler === onError) {
            activeErrorHandler = null;
          }
        };

        const finishResolve = (): void => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          resolve();
        };

        const onError = (error: Error): void => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          reject(error);
        };

        const onStateChange = (oldState: AudioPlayerState, newState: AudioPlayerState): void => {
          if (
            oldState.status !== AudioPlayerStatus.Idle &&
            newState.status === AudioPlayerStatus.Idle
          ) {
            finishResolve();
          }
        };

        const onAbort = (): void => {
          player.stop(true);
          finishResolve();
        };

        activeErrorHandler = onError;
        player.on("stateChange", onStateChange);
        signal.addEventListener("abort", onAbort, { once: true });

        try {
          const resource = createAudioResource(Readable.from([pcm48kStereo]), {
            inputType: StreamType.Raw,
          });
          player.play(resource);
          if (player.state.status === AudioPlayerStatus.Idle) {
            finishResolve();
          }
        } catch (error: unknown) {
          onError(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    stop(): void {
      player.stop(true);
    },
    dispose(): void {
      player.stop(true);
      subscription?.unsubscribe();
      player.removeAllListeners("stateChange");
    },
  };
}
