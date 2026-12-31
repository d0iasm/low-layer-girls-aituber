// Mouth shapes estimated from the audio the AI is about to play. The vowel analysis is a port of
// memelium's src/voice-worklet.ts (https://github.com/hikalium/memelium, MIT License,
// Copyright (c) 2026 hikalium), which does the same for a microphone.

export const VOWEL_NAMES = ["aa", "ih", "ou", "ee", "oh"] as const;

export interface MouthShape {
  /** How far the mouth is open, 0 (closed) to 1. */
  open: number;
  /** Mix of the five vowels in VRM order (aa, ih, ou, ee, oh); sums to 1. */
  vowels: number[];
}

const ANALYSIS_RATE = 8000;
/** 40ms at 8kHz. */
const FRAME_SIZE = 320;
const INPUT_RATE = 48_000;
const INPUT_FRAME_BYTES = 4;
const DECIMATION = INPUT_RATE / ANALYSIS_RATE;
const QUIET_LEVEL = 0.004;

// Approximate Japanese vowel resonances in Hz, in VRM order. Widths are tolerances on F1 and F2.
const RESONANCES = [
  { f1: 765, f2: 1350, width1: 145, width2: 280 },
  { f1: 295, f2: 2280, width1: 95, width2: 240 },
  { f1: 320, f2: 1510, width1: 105, width2: 300 },
  { f1: 550, f2: 1940, width1: 120, width2: 245 },
  { f1: 465, f2: 915, width1: 120, width2: 210 },
];
const WINDOW_SHAPE = Float64Array.from(
  { length: FRAME_SIZE },
  (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FRAME_SIZE - 1)),
);

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

export function closedMouth(): MouthShape {
  return { open: 0, vowels: [0.2, 0.2, 0.2, 0.2, 0.2] };
}

/** Formant frequencies from an order-10 autoregressive model (Levinson-Durbin recurrence). */
function formants(frame: Float64Array): number[] {
  const ac = new Float64Array(11);
  for (let lag = 0; lag < ac.length; lag += 1) {
    for (let j = lag; j < frame.length; j += 1) {
      ac[lag]! += frame[j]! * frame[j - lag]!;
    }
  }
  const coefficients = new Float64Array(ac.length);
  coefficients[0] = 1;
  let error = ac[0]! * 1.0001 + 1e-15;
  for (let n = 1; n < ac.length; n += 1) {
    let residual = ac[n]!;
    for (let j = 1; j < n; j += 1) {
      residual += coefficients[j]! * ac[n - j]!;
    }
    const reflection = -residual / error;
    for (let j = 1; j * 2 <= n; j += 1) {
      const old = coefficients[j]!;
      coefficients[j]! += reflection * coefficients[n - j]!;
      if (j * 2 !== n) {
        coefficients[n - j]! += reflection * old;
      }
    }
    coefficients[n] = reflection;
    error *= 1 - reflection * reflection;
  }
  // Minima of the prediction filter magnitude correspond to formants.
  const bins = new Float64Array(64);
  for (let k = 0; k < bins.length; k += 1) {
    const radians = (2 * Math.PI * k * 50) / ANALYSIS_RATE;
    let re = 1;
    let im = 0;
    for (let j = 1; j < coefficients.length; j += 1) {
      re += coefficients[j]! * Math.cos(radians * j);
      im += coefficients[j]! * Math.sin(radians * j);
    }
    bins[k] = re * re + im * im;
  }
  const peaks: number[] = [];
  for (let k = 4; k < bins.length - 2; k += 1) {
    if (bins[k]! >= bins[k - 1]! || bins[k]! > bins[k + 1]!) {
      continue;
    }
    // A shallow ripple in the valley before F2 is not a separate formant.
    if (bins[k - 2]! > bins[k]! * 1.06 && bins[k + 2]! > bins[k]! * 1.06) {
      peaks.push(k * 50);
    }
  }
  return peaks;
}

/** Normalized autocorrelation at plausible voice periods, for telling voice from noise. */
function periodicity(signal: Float64Array): number {
  let best = 0;
  for (let lag = 20; lag <= 105; lag += 2) {
    let cross = 0;
    let power = 0;
    for (let i = lag; i < signal.length; i += 2) {
      const a = signal[i]!;
      const b = signal[i - lag]!;
      cross += a * b;
      power += a * a + b * b;
    }
    best = Math.max(best, (2 * cross) / (power + 1e-12));
  }
  return best;
}

/** Estimates the mouth shape of 40ms of 8kHz mono audio (320 samples in -1..1). */
export function analyzeVoiceFrame(samples: Float32Array): MouthShape {
  if (samples.length !== FRAME_SIZE) {
    return closedMouth();
  }
  const signal = new Float64Array(FRAME_SIZE);
  let mean = 0;
  for (let i = 0; i < FRAME_SIZE; i += 1) {
    mean += samples[i]! / FRAME_SIZE;
  }
  let power = 0;
  for (let i = 0; i < FRAME_SIZE; i += 1) {
    signal[i] = samples[i]! - mean;
    power += signal[i]! ** 2;
  }
  const level = Math.sqrt(power / FRAME_SIZE);
  if (!Number.isFinite(level) || level < QUIET_LEVEL) {
    return closedMouth();
  }
  const voiced = clamp01((periodicity(signal) - 0.23) / 0.45);
  if (voiced === 0) {
    return closedMouth();
  }
  const open = clamp01(Math.log(level / QUIET_LEVEL) / Math.log(30)) * Math.sqrt(voiced);
  for (let i = FRAME_SIZE - 1; i >= 0; i -= 1) {
    signal[i] = (signal[i]! - (i > 0 ? signal[i - 1]! * 0.96 : 0)) * WINDOW_SHAPE[i]!;
  }
  const [f1, f2] = formants(signal);
  if (!f1 || !f2 || f1 > 1200) {
    return { ...closedMouth(), open: open * 0.4 };
  }
  const likelihood = RESONANCES.map((vowel) => {
    let cost = Infinity;
    // Marginalize approximately over different vocal tract lengths.
    for (const scale of [0.92, 1, 1.1, 1.22]) {
      const a = (f1 / scale - vowel.f1) / vowel.width1;
      const b = (f2 / scale - vowel.f2) / vowel.width2;
      cost = Math.min(cost, a * a + b * b + ((scale - 1) / 0.19) ** 2);
    }
    return Math.exp(-cost);
  });
  const sum = likelihood.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) {
    return { ...closedMouth(), open: open * 0.4 };
  }
  return { open, vowels: likelihood.map((value) => value / sum) };
}

export interface SpeechTrackOptions {
  /** Applied before analysis, to undo a playback volume that would read as a quiet voice. */
  gain?: number;
}

export interface SpeechTrack {
  /** Appends 48kHz stereo PCM16 in playback order. Expects whole stereo frames. */
  push(pcm48kStereo: Buffer): void;
  /** Mouth shape of the 40ms of audio that ends `positionMs` into the track. */
  shapeAt(positionMs: number): MouthShape;
  readonly durationMs: number;
}

/**
 * Keeps a small 8kHz mono copy of one reply's audio so that the mouth shape at any playback
 * position can be looked up later, when (and only if) that position is actually played.
 */
export function createSpeechTrack(options: SpeechTrackOptions = {}): SpeechTrack {
  const scale = (options.gain ?? 1) / 32_768 / DECIMATION;
  let samples = new Float32Array(ANALYSIS_RATE * 4);
  let length = 0;
  let sum = 0;
  let count = 0;

  return {
    push(pcm: Buffer): void {
      const frames = Math.floor(pcm.length / INPUT_FRAME_BYTES);
      const needed = length + Math.ceil((count + frames) / DECIMATION);
      if (needed > samples.length) {
        const grown = new Float32Array(Math.max(needed, samples.length * 2));
        grown.set(samples.subarray(0, length));
        samples = grown;
      }
      for (let frame = 0; frame < frames; frame += 1) {
        // Both channels carry the same signal.
        sum += pcm.readInt16LE(frame * INPUT_FRAME_BYTES);
        count += 1;
        if (count === DECIMATION) {
          samples[length] = sum * scale;
          length += 1;
          sum = 0;
          count = 0;
        }
      }
    },
    shapeAt(positionMs: number): MouthShape {
      const end = Math.min(length, Math.round((positionMs * ANALYSIS_RATE) / 1000));
      if (!(end > 0)) {
        return closedMouth();
      }
      const frame = new Float32Array(FRAME_SIZE);
      const start = end - FRAME_SIZE;
      frame.set(samples.subarray(Math.max(0, start), end), Math.max(0, -start));
      return analyzeVoiceFrame(frame);
    },
    get durationMs(): number {
      return (length * 1000) / ANALYSIS_RATE;
    },
  };
}
