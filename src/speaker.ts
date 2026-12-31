import { Readable } from "node:stream";
import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  createAudioPlayer,
  createAudioResource,
  type AudioPlayerState,
  type AudioResource,
  type VoiceConnection,
} from "@discordjs/voice";
import { GoogleGenAI } from "@google/genai";
import { toSpokenText } from "./catchphrase.js";

export const DEFAULT_GEMINI_TTS_MODEL = "gemini-3.8-flash-lite-tts";
export const DEFAULT_GEMINI_TTS_VOICE = "Leda";
export const DEFAULT_TTS_SAMPLE_RATE = 24_000;
export const DEFAULT_TTS_VOLUME_PERCENT = 60;
export const DEFAULT_TTS_LEAD_IN_MS = 100;
export const DISCORD_OUTPUT_SAMPLE_RATE = 48_000;
export const DISCORD_OUTPUT_CHANNELS = 2;
export const DISCORD_OUTPUT_FRAME_SAMPLES = 960;
const BYTES_PER_SAMPLE = 2;
export const DISCORD_OUTPUT_FRAME_BYTES =
  DISCORD_OUTPUT_FRAME_SAMPLES * DISCORD_OUTPUT_CHANNELS * BYTES_PER_SAMPLE;
const DISCORD_OUTPUT_BYTES_PER_SECOND =
  DISCORD_OUTPUT_SAMPLE_RATE * DISCORD_OUTPUT_CHANNELS * BYTES_PER_SAMPLE;
const TTS_TIMEOUT_MS = 30_000;
// Audio buffered before a reply counts as ready, to absorb network jitter in the TTS stream.
const PREBUFFER_BYTES = DISCORD_OUTPUT_BYTES_PER_SECOND / 5;
// 20ms frames the player may miss while waiting for the TTS stream before it gives up (2 seconds).
const MAX_MISSED_FRAMES = 100;

export interface Pcm16Format {
  sampleRate: number;
  channels: number;
}

export interface SpeechInteractionParams {
  model: string;
  store: false;
  stream: true;
  input: Array<{
    type: "user_input";
    content: Array<{
      type: "text";
      text: string;
    }>;
  }>;
  response_format: {
    type: "audio";
    mime_type: "audio/l16";
  };
  generation_config: {
    speech_config: Array<{
      voice: string;
    }>;
  };
}

export interface SpeechStreamEvent {
  event_type?: string | undefined;
  /** On the closing event of a stream: the finished interaction, with its token usage. */
  interaction?: { usage?: unknown } | undefined;
  delta?: unknown;
  error?: { message?: string | undefined } | undefined;
}

interface AudioDelta {
  type: "audio";
  data?: string | undefined;
  sample_rate?: number | undefined;
  channels?: number | undefined;
}

export type CreateSpeechInteraction = (
  params: SpeechInteractionParams,
  options?: { signal?: AbortSignal },
) => Promise<AsyncIterable<SpeechStreamEvent>>;

export interface GeminiSpeechSynthesizerOptions {
  apiKey: string;
  model: string;
  voice: string;
  /** Linear gain applied to the synthesized audio; 1 (the default) leaves it unchanged. */
  volume?: number;
  createInteraction?: CreateSpeechInteraction;
  /**
   * Watches each synthesis for the debug view: called with what is sent, and returns what to
   * call as the audio arrives. It runs on the playback path, so it must be cheap.
   */
  recordCall?: (call: { text: string; model: string; voice: string }) => SpeechCallObserver;
}

export interface SpeechCallObserver {
  firstAudio(): void;
  finish(usage?: unknown): void;
  fail(message: string): void;
}

function quietly(step: () => void): void {
  try {
    step();
  } catch {
    // The debug view must never break a reply.
  }
}

export interface SpeechSynthesizer {
  /** Yields 48kHz stereo PCM as it is generated. */
  synthesize(text: string, signal?: AbortSignal): AsyncIterable<Buffer>;
}

/** Watches one reply: first its audio in playback order, then when it is really playing. */
export interface SpeechObserver {
  /** Every PCM chunk queued for playback (48kHz stereo, lead-in included), before it can play. */
  push(pcm48kStereo: Buffer): void;
  /** The whole reply has been pushed, so its length is now known. Playback may still be going. */
  complete?(): void;
  start(): void;
  end(): void;
}

export type ReplyDropReason = "superseded" | "busy-timeout";

export interface VoiceSpeakerOptions {
  synthesizer: SpeechSynthesizer;
  playPcm: (pcm48kStereo: Readable, signal: AbortSignal) => Promise<void>;
  waitForFloor?: (signal: AbortSignal) => Promise<boolean>;
  /**
   * Silence played before each reply (default 0). The synthesized audio starts at full level in
   * its first few milliseconds, and listeners lose the first frames of a new talk burst.
   */
  leadInMs?: number;
  stopPlayback?: () => void;
  /** Called once per reply. The observer must be cheap: it runs on the playback path. */
  observeSpeech?: (text: string) => SpeechObserver;
  /** `synthesisMs` is the time until enough audio was buffered to start. */
  onStart?: (text: string, synthesisMs: number) => void;
  /** `playedMs` is how long the reply had been playing, including the lead-in silence. */
  onPlaybackEnd?: (interrupted: boolean, text: string, playedMs: number) => void;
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

export interface Pcm16Resampler {
  push(chunk: Buffer): Buffer;
  flush(): Buffer;
}

/**
 * Converts PCM16 chunks to 48kHz stereo with linear interpolation. State carries over between
 * chunks, so chunk boundaries may fall anywhere, even inside a sample.
 */
export function createPcm16To48kStereoResampler(format: Pcm16Format): Pcm16Resampler {
  if (format.sampleRate <= 0 || format.channels <= 0) {
    throw new Error(
      `Invalid PCM audio metadata (rate=${format.sampleRate}, channels=${format.channels}).`,
    );
  }
  const inputFrameBytes = format.channels * BYTES_PER_SAMPLE;
  const outputFrameBytes = DISCORD_OUTPUT_CHANNELS * BYTES_PER_SAMPLE;
  const rightOffset = format.channels >= 2 ? BYTES_PER_SAMPLE : 0;
  let pending: Buffer = Buffer.alloc(0);
  let pendingStartFrame = 0;
  let outputFrames = 0;

  const convert = (final: boolean): Buffer => {
    const endFrame = pendingStartFrame + Math.floor(pending.length / inputFrameBytes);
    // Interpolation needs the following frame, so hold back the last one until the end.
    const usableFrames = final ? endFrame : endFrame - 1;
    const targetFrames = Math.max(
      outputFrames,
      Math.ceil((usableFrames * DISCORD_OUTPUT_SAMPLE_RATE) / format.sampleRate),
    );
    const output = Buffer.allocUnsafe((targetFrames - outputFrames) * outputFrameBytes);
    let offset = 0;
    for (; outputFrames < targetFrames; outputFrames += 1) {
      const position = (outputFrames * format.sampleRate) / DISCORD_OUTPUT_SAMPLE_RATE;
      const index = Math.floor(position);
      const fraction = position - index;
      const current = (index - pendingStartFrame) * inputFrameBytes;
      const next = (Math.min(index + 1, endFrame - 1) - pendingStartFrame) * inputFrameBytes;
      for (const channelOffset of [0, rightOffset]) {
        const sample =
          pending.readInt16LE(current + channelOffset) * (1 - fraction) +
          pending.readInt16LE(next + channelOffset) * fraction;
        output.writeInt16LE(Math.round(sample), offset);
        offset += BYTES_PER_SAMPLE;
      }
    }
    const nextFrame = Math.min(
      Math.floor((outputFrames * format.sampleRate) / DISCORD_OUTPUT_SAMPLE_RATE),
      endFrame,
    );
    pending = pending.subarray((nextFrame - pendingStartFrame) * inputFrameBytes);
    pendingStartFrame = nextFrame;
    return output;
  };

  return {
    push(chunk: Buffer): Buffer {
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      return convert(false);
    },
    flush(): Buffer {
      const tail = convert(true);
      const partialFrame = outputFrames % DISCORD_OUTPUT_FRAME_SAMPLES;
      const paddingFrames = partialFrame === 0 ? 0 : DISCORD_OUTPUT_FRAME_SAMPLES - partialFrame;
      return Buffer.concat([tail, Buffer.alloc(paddingFrames * outputFrameBytes)]);
    },
  };
}

/** Scales PCM16 samples in place, clipping at full scale. Expects whole samples. */
export function scalePcm16(pcm: Buffer, volume: number): Buffer {
  if (volume === 1) {
    return pcm;
  }
  for (let offset = 0; offset + BYTES_PER_SAMPLE <= pcm.length; offset += BYTES_PER_SAMPLE) {
    const sample = Math.round(pcm.readInt16LE(offset) * volume);
    pcm.writeInt16LE(Math.max(-32_768, Math.min(32_767, sample)), offset);
  }
  return pcm;
}

/** Whole 20ms frames of 48kHz stereo silence covering at least `ms`. */
function createLeadInSilence(ms: number): Buffer {
  return Buffer.alloc(Math.ceil(Math.max(0, ms) / 20) * DISCORD_OUTPUT_FRAME_BYTES);
}

function isAudioDelta(delta: unknown): delta is AudioDelta {
  return typeof delta === "object" && delta !== null && "type" in delta && delta.type === "audio";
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

  const volume = options.volume ?? 1;

  return {
    async *synthesize(text: string, signal?: AbortSignal): AsyncGenerator<Buffer> {
      const trimmed = text.trim();
      if (trimmed === "") {
        return;
      }

      // Only the synthesis gets the rewritten readings; logs and captions keep `text`.
      const spoken = toSpokenText(trimmed);
      let call: SpeechCallObserver | undefined;
      quietly(() => {
        call = options.recordCall?.({ text: spoken, model: options.model, voice: options.voice });
      });
      let usage: unknown;
      let settled = false;
      try {
        const timeoutSignal = AbortSignal.timeout(TTS_TIMEOUT_MS);
        const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
        const events = await createInteraction(
          {
            model: options.model,
            store: false,
            stream: true,
            input: [
              {
                type: "user_input",
                content: [{ type: "text", text: spoken }],
              },
            ],
            response_format: {
              type: "audio",
              // The API streams little-endian samples for this type.
              mime_type: "audio/l16",
            },
            generation_config: {
              speech_config: [{ voice: options.voice }],
            },
          },
          { signal: requestSignal },
        );

        let resampler: Pcm16Resampler | null = null;
        for await (const event of events) {
          if (event.interaction?.usage !== undefined) {
            usage = event.interaction.usage;
          }
          if (event.event_type === "error") {
            throw new Error(`TTS stream failed: ${event.error?.message ?? "unknown error"}`);
          }
          if (!isAudioDelta(event.delta) || !event.delta.data) {
            continue;
          }
          if (!resampler) {
            quietly(() => call?.firstAudio());
          }
          resampler ??= createPcm16To48kStereoResampler({
            sampleRate: event.delta.sample_rate ?? DEFAULT_TTS_SAMPLE_RATE,
            channels: event.delta.channels ?? 1,
          });
          yield scalePcm16(resampler.push(Buffer.from(event.delta.data, "base64")), volume);
        }
        requestSignal.throwIfAborted();
        if (!resampler) {
          throw new Error("TTS response did not include audio data.");
        }
        settled = true;
        quietly(() => call?.finish(usage));
        yield scalePcm16(resampler.flush(), volume);
      } catch (error: unknown) {
        settled = true;
        const message = error instanceof Error ? error.message : String(error);
        quietly(() => call?.fail(message));
        throw error;
      } finally {
        // The reply was cut off or withdrawn before its audio had all arrived.
        if (!settled) {
          quietly(() => call?.fail("途中で止めた（割り込み・取り下げ）"));
        }
      }
    },
  };
}

interface BufferedSpeech {
  stream: Readable;
  /** Resolves once enough audio is buffered to start; false when there is no audio at all. */
  ready: Promise<boolean>;
}

function bufferSpeech(
  chunks: AsyncIterable<Buffer>,
  leadInMs: number,
  observe?: (chunk: Buffer | null) => void,
): BufferedSpeech {
  const stream = new Readable({ read() {} });
  // Failures before playback surface through `ready` or `stream.errored`.
  stream.on("error", () => {});

  const ready = new Promise<boolean>((resolve, reject) => {
    const pump = async (): Promise<void> => {
      // The lead-in plays while more audio arrives, so it counts toward the prebuffer.
      const leadIn = createLeadInSilence(leadInMs);
      const readyBytes = Math.max(1, PREBUFFER_BYTES - leadIn.length);
      let bufferedBytes = 0;
      for await (const chunk of chunks) {
        if (stream.destroyed) {
          return;
        }
        if (chunk.length === 0) {
          continue;
        }
        if (bufferedBytes === 0 && leadIn.length > 0) {
          observe?.(leadIn);
          stream.push(leadIn);
        }
        observe?.(chunk);
        stream.push(chunk);
        bufferedBytes += chunk.length;
        if (bufferedBytes >= readyBytes) {
          resolve(true);
        }
      }
      observe?.(null);
      stream.push(null);
      resolve(bufferedBytes > 0);
    };
    pump().catch((error: unknown) => {
      stream.destroy(error instanceof Error ? error : new Error(String(error)));
      reject(error);
    });
  });
  return { stream, ready };
}

export function createVoiceSpeaker(options: VoiceSpeakerOptions): VoiceSpeaker {
  const sessionAbort = new AbortController();
  let phase: "idle" | "preparing" | "playing" = "idle";
  let queuedText: string | null = null;
  let attemptAbort: AbortController | null = null;
  let stopped = false;

  const deliver = async (text: string, attempt: AbortController): Promise<void> => {
    const signal = AbortSignal.any([sessionAbort.signal, attempt.signal]);
    const synthesisStartedAt = performance.now();
    let synthesisMs = 0;
    // Observing is optional decoration: a failure there must never cost the reply.
    let observer: SpeechObserver | null = null;
    const observe = (action: (observer: SpeechObserver) => void): void => {
      if (!observer) {
        return;
      }
      try {
        action(observer);
      } catch {
        observer = null;
      }
    };
    try {
      observer = options.observeSpeech?.(text) ?? null;
    } catch {
      observer = null;
    }
    const speech = bufferSpeech(
      options.synthesizer.synthesize(text, signal),
      options.leadInMs ?? 0,
      observer
        ? (chunk) => observe((current) => (chunk ? current.push(chunk) : current.complete?.()))
        : undefined,
    );
    try {
      const hasAudio = await speech.ready;
      synthesisMs = performance.now() - synthesisStartedAt;
      if (!hasAudio && !signal.aborted) {
        return;
      }
      const acquired =
        signal.aborted || !options.waitForFloor || (await options.waitForFloor(signal));
      if (!signal.aborted && !acquired) {
        options.onDrop?.(text, "busy-timeout");
        return;
      }
      if (!signal.aborted && speech.stream.errored) {
        throw speech.stream.errored;
      }
    } catch (error: unknown) {
      if (!signal.aborted) {
        speech.stream.destroy();
        throw error;
      }
    } finally {
      if (signal.aborted) {
        speech.stream.destroy();
      }
    }
    if (sessionAbort.signal.aborted) {
      return;
    }
    if (attempt.signal.aborted) {
      options.onDrop?.(text, "superseded");
      return;
    }

    phase = "playing";
    const playbackStartedAt = performance.now();
    try {
      options.onStart?.(text, synthesisMs);
      observe((current) => current.start());
      await options.playPcm(speech.stream, signal);
    } catch (error: unknown) {
      if (!signal.aborted) {
        throw error;
      }
    } finally {
      speech.stream.destroy();
      observe((current) => current.end());
      options.onPlaybackEnd?.(
        attempt.signal.aborted,
        text,
        performance.now() - playbackStartedAt,
      );
    }
  };

  const drain = async (): Promise<void> => {
    if (phase !== "idle" || stopped) {
      return;
    }
    while (!stopped && queuedText !== null) {
      const text = queuedText;
      queuedText = null;
      phase = "preparing";
      const attempt = new AbortController();
      attemptAbort = attempt;
      try {
        await deliver(text, attempt);
      } catch (error: unknown) {
        if (!stopped) {
          options.onError(error);
        }
      } finally {
        // Also cancels a synthesis that is still running, such as after a busy-timeout.
        attempt.abort("finished");
        attemptAbort = null;
      }
    }
    phase = "idle";
    if (!stopped) {
      options.onIdle?.();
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
      if (phase === "preparing") {
        attemptAbort?.abort("superseded");
      }
    },
    interrupt(): boolean {
      if (phase !== "playing" || !attemptAbort || attemptAbort.signal.aborted) {
        return false;
      }
      attemptAbort.abort("barge-in");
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
  playPcm(pcm48kStereo: Readable, signal: AbortSignal): Promise<void>;
  /** Audio of the current reply handed to Discord so far, or null when nothing is playing. */
  positionMs(): number | null;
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
      maxMissedFrames: MAX_MISSED_FRAMES,
    },
  });
  const subscription = connection.subscribe(player);
  let activeErrorHandler: ((error: Error) => void) | null = null;
  let activeResource: AudioResource | null = null;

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
    playPcm(pcm48kStereo: Readable, signal: AbortSignal): Promise<void> {
      if (signal.aborted) {
        return Promise.resolve();
      }

      return new Promise<void>((resolve, reject) => {
        let settled = false;
        let resource: AudioResource | null = null;

        const cleanup = (): void => {
          if (activeResource === resource) {
            activeResource = null;
          }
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
          resource = createAudioResource(pcm48kStereo, {
            inputType: StreamType.Raw,
          });
          activeResource = resource;
          player.play(resource);
          if (player.state.status === AudioPlayerStatus.Idle) {
            finishResolve();
          }
        } catch (error: unknown) {
          onError(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    positionMs(): number | null {
      return activeResource && !activeResource.ended ? activeResource.playbackDuration : null;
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
