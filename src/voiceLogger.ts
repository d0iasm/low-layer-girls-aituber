import type { EventEmitter } from "node:events";
import type { Readable } from "node:stream";
import { EndBehaviorType } from "@discordjs/voice";
import prism from "prism-media";

export const OPUS_SAMPLE_RATE = 48_000;
export const OPUS_CHANNELS = 1;
export const OPUS_FRAME_SIZE = 960;
const BYTES_PER_SAMPLE = 2;
const PCM_BYTES_PER_SECOND = OPUS_SAMPLE_RATE * OPUS_CHANNELS * BYTES_PER_SAMPLE;
const MAX_DECODE_ERRORS_PER_UTTERANCE = 10;
const MIN_UTTERANCE_DURATION_SECONDS = 0.2;
const MIN_UTTERANCE_PEAK = 0.01;
// Frames quieter than this share of the utterance's loudest frame count as silence.
const SILENCE_PEAK_RATIO = 0.05;
// Audio kept from before the voice starts, so that its onset is not cut off.
const PREROLL_PCM_BYTES = PCM_BYTES_PER_SECOND * 0.2;
const DEFAULT_MAX_UTTERANCE_PCM_BYTES = PCM_BYTES_PER_SECOND * 30;

export interface CapturedUtterance {
  userId: string;
  speaker: string;
  speakerName: string;
  startedAt: Date;
  /** When the last voiced frame arrived. */
  endedAt: Date;
  durationSeconds: number;
  pcm48kMono: Buffer;
  peak: number;
}

export interface AudioDecoderLike extends EventEmitter {
  readonly destroyed: boolean;
  readonly errored?: Error | null;
  readonly writableEnded: boolean;
  write(chunk: Buffer): boolean;
  destroy(error?: Error): unknown;
}

export interface VoiceReceiverLike {
  speaking: {
    on(event: "start", listener: (userId: string) => void): unknown;
    off(event: "start", listener: (userId: string) => void): unknown;
  };
  subscribe(
    userId: string,
    options: { end: { behavior: EndBehaviorType.AfterSilence; duration: number } },
  ): Readable;
}

export interface VoiceLoggerOptions {
  silenceTimeoutMs: number;
  resolveSpeakerName: (userId: string) => string | undefined;
  shouldIgnoreUser?: (userId: string) => boolean;
  onAudioFrame?: (peak: number, timestampMs: number) => void;
  /** Every decoded frame of every person (48kHz mono PCM16), as it arrives. */
  onPcmFrame?: (userId: string, pcm48kMono: Buffer) => void;
  onUtterance?: (utterance: CapturedUtterance) => void;
  maxUtterancePcmBytes?: number;
  writeLine?: (line: string) => void;
  createDecoder?: () => AudioDecoderLike;
  now?: () => Date;
}

/** The audio so far of an utterance that is still going on. */
export interface ActiveSpeechSnapshot {
  userId: string;
  speaker: string;
  pcm48kMono: Buffer;
}

export interface VoiceLoggerHandle {
  /**
   * Returns the newest `maxSeconds` of every utterance whose voice was heard within `recentMs`.
   */
  snapshotActiveSpeech(maxSeconds: number, recentMs: number): ActiveSpeechSnapshot[];
  stop(): void;
}

export function formatLogLine(tag: string, message: string, now: Date = new Date()): string {
  return `[${now.toISOString()}] [${tag.padEnd(5, " ")}] ${message}`;
}

export function formatSpeaker(userId: string, displayName: string | undefined): string {
  if (!displayName || displayName === userId) {
    return userId;
  }
  return `${displayName} (${userId})`;
}

export function computePeakPcm16(pcm: Buffer, currentPeak: number): number {
  let peak = currentPeak;
  const usableLength = pcm.length - (pcm.length % BYTES_PER_SAMPLE);
  for (let offset = 0; offset < usableLength; offset += BYTES_PER_SAMPLE) {
    const amplitude = Math.abs(pcm.readInt16LE(offset)) / 32_768;
    if (amplitude > peak) {
      peak = amplitude;
    }
  }
  return peak;
}

export function formatPcmDurationSeconds(pcmBytes: number): string {
  return (pcmBytes / PCM_BYTES_PER_SECOND).toFixed(2);
}

function createDefaultDecoder(): AudioDecoderLike {
  return new prism.opus.Decoder({
    rate: OPUS_SAMPLE_RATE,
    channels: OPUS_CHANNELS,
    frameSize: OPUS_FRAME_SIZE,
  });
}

export function attachVoiceLogger(
  receiver: VoiceReceiverLike,
  options: VoiceLoggerOptions,
): VoiceLoggerHandle {
  const writeLine = options.writeLine ?? ((line: string) => console.log(line));
  const createDecoder = options.createDecoder ?? createDefaultDecoder;
  const now = options.now ?? (() => new Date());
  const onUtterance = options.onUtterance;
  const maxUtterancePcmBytes = options.maxUtterancePcmBytes ?? DEFAULT_MAX_UTTERANCE_PCM_BYTES;
  const activeCleanups = new Map<string, () => void>();
  const activeSnapshots = new Map<
    string,
    (maxSeconds: number, recentMs: number) => ActiveSpeechSnapshot | null
  >();
  let stopped = false;

  const log = (tag: string, message: string): void => {
    writeLine(formatLogLine(tag, message, now()));
  };

  const onSpeakingStart = (userId: string): void => {
    if (stopped || activeCleanups.has(userId) || options.shouldIgnoreUser?.(userId)) {
      return;
    }

    const resolvedName = options.resolveSpeakerName(userId);
    const speakerName = resolvedName && resolvedName.trim() !== "" ? resolvedName : userId;
    const speaker = formatSpeaker(userId, resolvedName);
    log("START", speaker);

    const opusStream = receiver.subscribe(userId, {
      end: {
        behavior: EndBehaviorType.AfterSilence,
        duration: options.silenceTimeoutMs,
      },
    });

    let packets = 0;
    let opusBytes = 0;
    let pcmBytes = 0;
    let peak = 0;
    let decodeErrors = 0;
    let finished = false;
    let decoder: AudioDecoderLike | null = null;
    const failedDecoders = new WeakSet<AudioDecoderLike>();
    let segmentChunks: Buffer[] = [];
    let segmentBytes = 0;
    let segmentPeak = 0;
    let segmentStartedAt = now();
    let segmentVoicedAt = segmentStartedAt;
    let voiceEndTimer: ReturnType<typeof setTimeout> | null = null;

    const clearVoiceEndTimer = (): void => {
      if (voiceEndTimer !== null) {
        clearTimeout(voiceEndTimer);
        voiceEndTimer = null;
      }
    };

    const flushSegment = (): void => {
      clearVoiceEndTimer();
      if (!onUtterance || segmentBytes === 0) {
        segmentChunks = [];
        segmentBytes = 0;
        segmentPeak = 0;
        return;
      }
      const chunks = segmentChunks;
      const bytes = segmentBytes;
      const capturedPeak = segmentPeak;
      const startedAt = segmentStartedAt;
      const endedAt = segmentVoicedAt;

      segmentChunks = [];
      segmentBytes = 0;
      segmentPeak = 0;
      segmentStartedAt = now();

      const durationSeconds = bytes / PCM_BYTES_PER_SECOND;
      if (durationSeconds < MIN_UTTERANCE_DURATION_SECONDS || capturedPeak < MIN_UTTERANCE_PEAK) {
        return;
      }

      onUtterance({
        userId,
        speaker,
        speakerName,
        startedAt,
        endedAt,
        durationSeconds,
        pcm48kMono: Buffer.concat(chunks, bytes),
        peak: capturedPeak,
      });
    };

    // Clients may keep sending near-silent packets long after the speaker stops, which keeps the
    // stream open. Detect the end of the voice from the audio itself instead of waiting for that.
    const trackVoice = (framePeak: number): void => {
      if (framePeak >= Math.max(MIN_UTTERANCE_PEAK, segmentPeak * SILENCE_PEAK_RATIO)) {
        segmentVoicedAt = now();
        if (segmentPeak < MIN_UTTERANCE_PEAK) {
          segmentStartedAt = segmentVoicedAt;
        }
        clearVoiceEndTimer();
        voiceEndTimer = setTimeout(flushSegment, options.silenceTimeoutMs);
      }
      segmentPeak = Math.max(segmentPeak, framePeak);
    };

    const trimPreroll = (): void => {
      while (segmentChunks.length > 1 && segmentBytes - segmentChunks[0]!.length >= PREROLL_PCM_BYTES) {
        segmentBytes -= segmentChunks.shift()!.length;
      }
    };

    const handleDecodeError = (target: AudioDecoderLike, error: Error): void => {
      if (failedDecoders.has(target)) {
        return;
      }
      failedDecoders.add(target);
      decodeErrors += 1;
      if (decoder === target) {
        decoder = null;
      }
      if (!target.destroyed) {
        target.destroy();
      }
      if (decodeErrors === 1 && !finished) {
        log("WARN", `${speaker} opus decode error: ${error.message}`);
      }
    };

    const ensureDecoder = (): AudioDecoderLike | null => {
      if (decodeErrors >= MAX_DECODE_ERRORS_PER_UTTERANCE) {
        return null;
      }
      if (decoder && !decoder.destroyed && !decoder.writableEnded && !decoder.errored) {
        return decoder;
      }
      const next = createDecoder();
      next.on("data", (pcm: Buffer) => {
        if (finished) {
          return;
        }
        const framePeak = computePeakPcm16(pcm, 0);
        if (framePeak > peak) {
          peak = framePeak;
        }
        pcmBytes += pcm.length;
        if (pcm.length > 0) {
          options.onAudioFrame?.(framePeak, now().getTime());
          options.onPcmFrame?.(userId, pcm);
        }
        if (onUtterance && pcm.length > 0) {
          segmentChunks.push(pcm);
          segmentBytes += pcm.length;
          trackVoice(framePeak);
          if (segmentPeak < MIN_UTTERANCE_PEAK) {
            trimPreroll();
          } else if (segmentBytes >= maxUtterancePcmBytes) {
            flushSegment();
          }
        }
      });
      next.on("error", (error: Error) => {
        handleDecodeError(next, error);
      });
      decoder = next;
      return next;
    };

    const finish = (reason?: string): void => {
      if (finished) {
        return;
      }
      finished = true;
      activeCleanups.delete(userId);
      activeSnapshots.delete(userId);

      if (decoder && !decoder.destroyed) {
        decoder.destroy();
      }
      decoder = null;

      if (!opusStream.destroyed) {
        opusStream.destroy();
      }

      const fields = [
        `duration=${formatPcmDurationSeconds(pcmBytes)}s`,
        `packets=${packets}`,
        `opus=${opusBytes}B`,
        `pcm=${pcmBytes}B`,
        `peak=${peak.toFixed(3)}`,
      ];
      if (decodeErrors > 0) {
        fields.push(`decodeErrors=${decodeErrors}`);
      }
      if (reason) {
        fields.push(`reason=${reason}`);
      }
      log("END", `${speaker} ${fields.join(" ")}`);
      if (!reason) {
        flushSegment();
      } else {
        clearVoiceEndTimer();
        segmentChunks = [];
        segmentBytes = 0;
        segmentPeak = 0;
      }
    };

    activeCleanups.set(userId, () => finish("stopped"));
    activeSnapshots.set(userId, (maxSeconds, recentMs) => {
      if (
        segmentPeak < MIN_UTTERANCE_PEAK ||
        now().getTime() - segmentVoicedAt.getTime() > recentMs
      ) {
        return null;
      }
      const pcm = Buffer.concat(segmentChunks, segmentBytes);
      const maxBytes = Math.floor(PCM_BYTES_PER_SECOND * maxSeconds);
      const start = Math.max(0, pcm.length - maxBytes);
      return {
        userId,
        speaker,
        pcm48kMono: pcm.subarray(start - (start % BYTES_PER_SAMPLE)),
      };
    });

    opusStream.on("data", (chunk: Buffer) => {
      if (finished) {
        return;
      }
      packets += 1;
      opusBytes += chunk.length;
      const activeDecoder = ensureDecoder();
      if (activeDecoder && !activeDecoder.destroyed && !activeDecoder.writableEnded) {
        activeDecoder.write(chunk);
        if (activeDecoder.errored) {
          handleDecodeError(activeDecoder, activeDecoder.errored);
        }
      }
    });

    opusStream.once("error", (error: Error) => {
      log("ERROR", `${speaker} stream error: ${error.message}`);
      finish("stream-error");
    });
    opusStream.once("end", () => finish());
    opusStream.once("close", () => finish());
  };

  receiver.speaking.on("start", onSpeakingStart);

  return {
    snapshotActiveSpeech(maxSeconds: number, recentMs: number): ActiveSpeechSnapshot[] {
      const snapshots: ActiveSpeechSnapshot[] = [];
      for (const snapshot of activeSnapshots.values()) {
        const taken = snapshot(maxSeconds, recentMs);
        if (taken) {
          snapshots.push(taken);
        }
      }
      return snapshots;
    },
    stop(): void {
      if (stopped) {
        return;
      }
      stopped = true;
      receiver.speaking.off("start", onSpeakingStart);
      for (const cleanup of [...activeCleanups.values()]) {
        cleanup();
      }
    },
  };
}
