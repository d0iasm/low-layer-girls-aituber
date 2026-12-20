export const DEFAULT_VOICE_ACTIVITY_PEAK = 0.025;
export const DEFAULT_VOICE_QUIET_GAP_MS = 450;
export const DEFAULT_VOICE_HOLD_MAX_MS = 4500;
export const DEFAULT_VOICE_BARGE_IN_MS = 700;
const DEFAULT_BURST_WINDOW_MS = 120;
const DEFAULT_BARGE_IN_RESET_GAP_MS = 250;

export interface VoiceFloorDetectorOptions {
  peakThreshold?: number;
  quietGapMs?: number;
  maxHoldMs?: number;
  bargeInMs?: number;
  burstWindowMs?: number;
  bargeInResetGapMs?: number;
  onBargeIn?: () => void;
  now?: () => number;
}

export interface VoiceFloorDetector {
  recordFrame(peak: number, timestampMs?: number): void;
  getSilenceMs(timestampMs?: number): number | null;
  isQuiet(timestampMs?: number): boolean;
  setPlaying(playing: boolean): void;
  waitForQuietFloor(signal?: AbortSignal): Promise<boolean>;
  stop(): void;
}

interface FloorWaiter {
  resolve: (acquired: boolean) => void;
  quietTimer: ReturnType<typeof setTimeout> | null;
  deadlineTimer: ReturnType<typeof setTimeout> | null;
  deadlineMs: number;
  signal: AbortSignal | undefined;
  onAbort: () => void;
}

export function createVoiceFloorDetector(
  options: VoiceFloorDetectorOptions = {},
): VoiceFloorDetector {
  const peakThreshold = options.peakThreshold ?? DEFAULT_VOICE_ACTIVITY_PEAK;
  const quietGapMs = options.quietGapMs ?? DEFAULT_VOICE_QUIET_GAP_MS;
  const maxHoldMs = options.maxHoldMs ?? DEFAULT_VOICE_HOLD_MAX_MS;
  const bargeInMs = options.bargeInMs ?? DEFAULT_VOICE_BARGE_IN_MS;
  const burstWindowMs = options.burstWindowMs ?? DEFAULT_BURST_WINDOW_MS;
  const bargeInResetGapMs = options.bargeInResetGapMs ?? DEFAULT_BARGE_IN_RESET_GAP_MS;
  const now = options.now ?? (() => Date.now());

  let prevRawVoicedMs: number | null = null;
  let lastVoicedAtMs: number | null = null;
  let playing = false;
  let bargeInStartMs: number | null = null;
  let lastBargeInFrameMs: number | null = null;
  let waiter: FloorWaiter | null = null;
  let stopped = false;

  const getSilenceMs = (timestampMs = now()): number | null => {
    if (lastVoicedAtMs === null) {
      return null;
    }
    return Math.max(0, timestampMs - lastVoicedAtMs);
  };

  const isQuiet = (timestampMs = now()): boolean => {
    const silenceMs = getSilenceMs(timestampMs);
    return silenceMs === null || silenceMs >= quietGapMs;
  };

  const settleWaiter = (acquired: boolean): void => {
    const current = waiter;
    if (!current) {
      return;
    }
    waiter = null;
    if (current.quietTimer !== null) {
      clearTimeout(current.quietTimer);
    }
    if (current.deadlineTimer !== null) {
      clearTimeout(current.deadlineTimer);
    }
    current.signal?.removeEventListener("abort", current.onAbort);
    current.resolve(acquired);
  };

  const scheduleQuietCheck = (current: FloorWaiter): void => {
    if (current.quietTimer !== null) {
      clearTimeout(current.quietTimer);
      current.quietTimer = null;
    }
    const ts = now();
    const silenceMs = getSilenceMs(ts);
    if (silenceMs === null || silenceMs >= quietGapMs) {
      settleWaiter(true);
      return;
    }
    const remainingQuiet = quietGapMs - silenceMs;
    if (ts + remainingQuiet > current.deadlineMs) {
      return;
    }
    current.quietTimer = setTimeout(() => {
      if (waiter !== current) {
        return;
      }
      scheduleQuietCheck(current);
    }, remainingQuiet);
  };

  return {
    recordFrame(peak: number, timestampMs = now()): void {
      if (stopped || peak < peakThreshold) {
        return;
      }
      // Require two voiced frames within burstWindowMs to ignore isolated keystroke clicks.
      const isBurst = prevRawVoicedMs !== null && timestampMs - prevRawVoicedMs <= burstWindowMs;
      prevRawVoicedMs = timestampMs;
      if (!isBurst) {
        return;
      }

      if (lastVoicedAtMs === null || timestampMs > lastVoicedAtMs) {
        lastVoicedAtMs = timestampMs;
      }

      if (playing && bargeInMs > 0) {
        if (
          bargeInStartMs === null ||
          (lastBargeInFrameMs !== null && timestampMs - lastBargeInFrameMs > bargeInResetGapMs)
        ) {
          bargeInStartMs = timestampMs;
        }
        lastBargeInFrameMs = timestampMs;
        if (timestampMs - bargeInStartMs >= bargeInMs) {
          bargeInStartMs = null;
          lastBargeInFrameMs = null;
          options.onBargeIn?.();
        }
      }

      if (waiter) {
        scheduleQuietCheck(waiter);
      }
    },
    getSilenceMs,
    isQuiet,
    setPlaying(nextPlaying: boolean): void {
      playing = nextPlaying;
      bargeInStartMs = null;
      lastBargeInFrameMs = null;
    },
    waitForQuietFloor(signal?: AbortSignal): Promise<boolean> {
      if (stopped || signal?.aborted) {
        return Promise.resolve(false);
      }
      if (isQuiet()) {
        return Promise.resolve(true);
      }
      settleWaiter(false);

      return new Promise<boolean>((resolve) => {
        const deadlineMs = now() + maxHoldMs;
        const onAbort = (): void => {
          settleWaiter(false);
        };
        const current: FloorWaiter = {
          resolve,
          quietTimer: null,
          deadlineTimer: null,
          deadlineMs,
          signal,
          onAbort,
        };
        waiter = current;
        signal?.addEventListener("abort", onAbort, { once: true });
        current.deadlineTimer = setTimeout(() => {
          if (waiter === current) {
            settleWaiter(false);
          }
        }, maxHoldMs);
        scheduleQuietCheck(current);
      });
    },
    stop(): void {
      if (stopped) {
        return;
      }
      stopped = true;
      playing = false;
      bargeInStartMs = null;
      lastBargeInFrameMs = null;
      settleWaiter(false);
    },
  };
}
