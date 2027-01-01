import { downsample48kTo16kPcm16 } from "./transcriber.js";

/** One decoded Discord frame: 20ms of 48kHz mono PCM16. */
export const MIXER_FRAME_BYTES = 960 * 2;
export const MIXER_FRAME_MS = 20;
/** Silence sent after the last voice, so the far end hears that the talk has stopped. */
export const DEFAULT_MIXER_TAIL_MS = 1_200;
// A talker's frames wait this long before the first is sent, which rides out bursts from Discord.
const PRIME_FRAMES = 2;
// Empty ticks after which a talker counts as stopped.
const STOP_TICKS = 5;
// A talker's frames held back at most (half a second); older ones are dropped.
const MAX_QUEUED_FRAMES = 25;
// Frames caught up in one tick after the timer was late.
const MAX_FRAMES_PER_TICK = 5;

export interface LiveMixerOptions {
  /** Receives 20ms of the mix as 16kHz mono PCM16, in real time while anyone talks. */
  onAudio: (pcm16kMono: Buffer) => void;
  /** Called once when everyone has stopped and the trailing silence has been sent. */
  onIdle: () => void;
  tailMs?: number;
  now?: () => number;
  setInterval?: (tick: () => void, ms: number) => unknown;
  clearInterval?: (timer: unknown) => void;
}

export interface LiveMixer {
  /** A frame of one talker. Frames of different talkers that overlap in time are added. */
  push(userId: string, pcm48kMono: Buffer): void;
  stop(): void;
}

interface Talker {
  queue: Buffer[];
  primed: boolean;
  emptyTicks: number;
}

/**
 * Joins the separate streams Discord sends per talker into the one stream the Live API takes.
 * Discord sends nothing while a person is silent, so the mix runs on its own clock: one frame
 * every 20ms while anyone talks, then a short silence, then nothing.
 */
export function createLiveMixer(options: LiveMixerOptions): LiveMixer {
  const now = options.now ?? (() => performance.now());
  const startTimer = options.setInterval ?? ((tick, ms) => setInterval(tick, ms));
  const stopTimer =
    options.clearInterval ?? ((timer) => clearInterval(timer as ReturnType<typeof setInterval>));
  const tailTicks = Math.ceil((options.tailMs ?? DEFAULT_MIXER_TAIL_MS) / MIXER_FRAME_MS);
  const talkers = new Map<string, Talker>();
  let timer: unknown = null;
  let startedAt = 0;
  let emitted = 0;
  let silentTicks = 0;
  let stopped = false;

  const mixFrame = (): Buffer | null => {
    let mix: Int32Array | null = null;
    for (const [userId, talker] of talkers) {
      if (!talker.primed) {
        if (talker.queue.length >= PRIME_FRAMES) {
          talker.primed = true;
        } else {
          // A lone frame that nothing follows is still sent, a little late.
          talker.emptyTicks += 1;
          if (talker.emptyTicks >= STOP_TICKS && talker.queue.length > 0) {
            talker.primed = true;
          } else {
            if (talker.emptyTicks >= STOP_TICKS) {
              talkers.delete(userId);
            }
            continue;
          }
        }
      }
      const frame = talker.queue.shift();
      if (!frame) {
        talker.emptyTicks += 1;
        if (talker.emptyTicks >= STOP_TICKS) {
          talkers.delete(userId);
        }
        continue;
      }
      talker.emptyTicks = 0;
      mix ??= new Int32Array(MIXER_FRAME_BYTES / 2);
      const samples = Math.min(mix.length, Math.floor(frame.length / 2));
      for (let i = 0; i < samples; i += 1) {
        mix[i] = mix[i]! + frame.readInt16LE(i * 2);
      }
    }
    if (!mix) {
      return null;
    }
    const output = Buffer.allocUnsafe(MIXER_FRAME_BYTES);
    for (let i = 0; i < mix.length; i += 1) {
      output.writeInt16LE(Math.max(-32_768, Math.min(32_767, mix[i]!)), i * 2);
    }
    return output;
  };

  const halt = (): void => {
    if (timer !== null) {
      stopTimer(timer);
      timer = null;
    }
  };

  const tick = (): void => {
    if (stopped) {
      return;
    }
    const due = Math.floor((now() - startedAt) / MIXER_FRAME_MS) - emitted;
    if (due > MAX_FRAMES_PER_TICK) {
      // The process was held up: the missed time is skipped, not sent late in one piece.
      emitted += due - MAX_FRAMES_PER_TICK;
    }
    for (let i = 0; i < Math.min(due, MAX_FRAMES_PER_TICK); i += 1) {
      emitted += 1;
      const frame = mixFrame();
      if (frame) {
        silentTicks = 0;
        options.onAudio(downsample48kTo16kPcm16(frame));
        continue;
      }
      silentTicks += 1;
      if (silentTicks > tailTicks && talkers.size === 0) {
        halt();
        options.onIdle();
        return;
      }
      options.onAudio(Buffer.alloc(MIXER_FRAME_BYTES / 3));
    }
  };

  return {
    push(userId: string, pcm48kMono: Buffer): void {
      if (stopped || pcm48kMono.length === 0) {
        return;
      }
      let talker = talkers.get(userId);
      if (!talker) {
        talker = { queue: [], primed: false, emptyTicks: 0 };
        talkers.set(userId, talker);
      }
      // The decoder normally hands over one 20ms frame at a time; anything longer is cut up.
      for (let offset = 0; offset < pcm48kMono.length; offset += MIXER_FRAME_BYTES) {
        talker.queue.push(pcm48kMono.subarray(offset, offset + MIXER_FRAME_BYTES));
      }
      if (talker.queue.length > MAX_QUEUED_FRAMES) {
        talker.queue.splice(0, talker.queue.length - MAX_QUEUED_FRAMES);
      }
      if (timer === null) {
        startedAt = now();
        emitted = 0;
        silentTicks = 0;
        timer = startTimer(tick, MIXER_FRAME_MS);
      }
    },
    stop(): void {
      stopped = true;
      halt();
      talkers.clear();
    },
  };
}
