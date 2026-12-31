import type { SpeechObserver } from "./speaker.js";
import { closedMouth, createSpeechTrack, type MouthShape } from "./speechShape.js";

export const DEFAULT_AVATAR_VRM_PATH = "avatar/noa.vrm";
/** Stand-in model next to the real one, shown until the real one exists. */
export const AVATAR_PLACEHOLDER_FILE = "placeholder.vrm";

const MOUTH_TICK_MS = 20;
// Ticks without playback progress (a stalled TTS stream) before the mouth closes.
const STALLED_TICKS = 3;

export type AvatarEvent =
  | { type: "speech"; speaking: boolean }
  | { type: "mouth"; open: number; vowels: number[] };

export interface AvatarFeed {
  readonly speaking: boolean;
  publish(event: AvatarEvent): void;
  subscribe(listener: (event: AvatarEvent) => void): () => void;
  hasSubscribers(): boolean;
}

/** Fan-out of what the avatar should be doing right now. Nothing is buffered. */
export function createAvatarFeed(): AvatarFeed {
  const listeners = new Set<(event: AvatarEvent) => void>();
  let speaking = false;
  return {
    get speaking(): boolean {
      return speaking;
    },
    publish(event): void {
      if (event.type === "speech") {
        speaking = event.speaking;
      }
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch {
          // A broken viewer must never reach the voice path.
        }
      }
    },
    subscribe(listener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hasSubscribers(): boolean {
      return listeners.size > 0;
    },
  };
}

export interface MouthObserverOptions {
  feed: AvatarFeed;
  /** How much of the current reply has really been played, or null when nothing is playing. */
  getPositionMs: () => number | null;
  /** Gain that undoes the playback volume before the audio is analyzed. */
  gain?: number;
  tickMs?: number;
}

const round = (value: number): number => Math.round(value * 1000) / 1000;

/**
 * Drives the avatar's mouth from one reply. The mouth follows the playback position reported by
 * the audio player, not the time the audio was synthesized, so it stays with the voice when the
 * stream stalls and stops the moment the reply is interrupted.
 */
export function createMouthObserver(options: MouthObserverOptions): SpeechObserver {
  const { feed } = options;
  const track = createSpeechTrack(options.gain === undefined ? {} : { gain: options.gain });
  let timer: NodeJS.Timeout | null = null;
  let lastPosition = -1;
  let stalledTicks = 0;
  let mouthOpen = false;

  const publishMouth = (shape: MouthShape): void => {
    if (shape.open === 0 && !mouthOpen) {
      return;
    }
    mouthOpen = shape.open > 0;
    feed.publish({ type: "mouth", open: round(shape.open), vowels: shape.vowels.map(round) });
  };

  const tick = (): void => {
    if (!feed.hasSubscribers()) {
      mouthOpen = false;
      return;
    }
    const position = options.getPositionMs();
    if (position === null) {
      publishMouth(closedMouth());
      return;
    }
    stalledTicks = position === lastPosition ? stalledTicks + 1 : 0;
    lastPosition = position;
    publishMouth(stalledTicks >= STALLED_TICKS ? closedMouth() : track.shapeAt(position));
  };

  return {
    push(pcm): void {
      track.push(pcm);
    },
    start(): void {
      if (timer) {
        return;
      }
      feed.publish({ type: "speech", speaking: true });
      timer = setInterval(tick, options.tickMs ?? MOUTH_TICK_MS);
    },
    end(): void {
      if (!timer) {
        return;
      }
      clearInterval(timer);
      timer = null;
      mouthOpen = true;
      publishMouth(closedMouth());
      feed.publish({ type: "speech", speaking: false });
    },
  };
}
