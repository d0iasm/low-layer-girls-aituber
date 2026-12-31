import type { AvatarPose } from "./avatarPose.js";
import type { AsmStream, CodeStreamEvent, StageState } from "./asmStream.js";
import type { SpeechObserver } from "./speaker.js";
import { closedMouth, createSpeechTrack, type MouthShape } from "./speechShape.js";

export const DEFAULT_AVATAR_VRM_PATH = "avatar/noa.vrm";
/** Stand-in model next to the real one, shown until the real one exists. */
export const AVATAR_PLACEHOLDER_FILE = "placeholder.vrm";
/** Keeps the choices made for the avatar (which effects are on) across restarts. */
export const AVATAR_STATE_FILE = "state.json";

const MOUTH_TICK_MS = 20;
// Ticks without playback progress (a stalled TTS stream) before the mouth closes.
const STALLED_TICKS = 3;
const CAPTION_TAIL_MS = 150;

export type AvatarEvent =
  /** `text` is the reply being spoken, present when speaking starts. */
  | { type: "speech"; speaking: boolean; text?: string }
  | { type: "mouth"; open: number; vowels: number[] }
  /** How many characters (code points) of the reply have been spoken so far. */
  | { type: "caption"; chars: number }
  /** The avatar takes a pose (see avatarPose.ts). */
  | { type: "pose"; pose: AvatarPose }
  /** A line of a program comes out of the mouth, or the program is whole. */
  | CodeStreamEvent
  /** Whether code comes out of the mouth, and in which language. */
  | ({ type: "effects" } & StageState);

export interface AvatarFeed {
  readonly speaking: boolean;
  /** The reply being spoken and how far it has got, for a viewer that joins in the middle. */
  readonly caption: { text: string; chars: number } | null;
  /** The last reported state of the stage effects, or null before any report. */
  readonly effects: StageState | null;
  publish(event: AvatarEvent): void;
  subscribe(listener: (event: AvatarEvent) => void): () => void;
  hasSubscribers(): boolean;
}

/** Fan-out of what the avatar should be doing right now. Nothing is buffered. */
export function createAvatarFeed(): AvatarFeed {
  const listeners = new Set<(event: AvatarEvent) => void>();
  let speaking = false;
  let caption: { text: string; chars: number } | null = null;
  let effects: StageState | null = null;
  return {
    get effects(): StageState | null {
      return effects;
    },
    get speaking(): boolean {
      return speaking;
    },
    get caption(): { text: string; chars: number } | null {
      return caption;
    },
    publish(event): void {
      if (event.type === "speech") {
        speaking = event.speaking;
        caption = event.speaking && event.text !== undefined ? { text: event.text, chars: 0 } : null;
      } else if (event.type === "caption" && caption) {
        caption.chars = event.chars;
      } else if (event.type === "effects") {
        effects = { asm: event.asm, lang: event.lang };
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
  /** The reply's text, shown to viewers as it is spoken. */
  text?: string;
  /** Silence at the start of the audio, before the first word. */
  leadInMs?: number;
  /** Guesses the part of `text` spoken after `spokenMs`, while the reply's length is unknown. */
  estimateSpokenText?: (text: string, spokenMs: number) => string;
  /** A pose the avatar takes when this reply starts to play. */
  pose?: AvatarPose;
  /** The assembly code effect; its lines come out while the mouth moves. */
  asm?: AsmStream;
}

const round = (value: number): number => Math.round(value * 1000) / 1000;

/**
 * Drives the avatar's mouth from one reply. The mouth follows the playback position reported by
 * the audio player, not the time the audio was synthesized, so it stays with the voice when the
 * stream stalls and stops the moment the reply is interrupted.
 */
export function createMouthObserver(options: MouthObserverOptions): SpeechObserver {
  const { feed } = options;
  const tickMs = options.tickMs ?? MOUTH_TICK_MS;
  const track = createSpeechTrack(options.gain === undefined ? {} : { gain: options.gain });
  let timer: NodeJS.Timeout | null = null;
  let lastPosition = -1;
  let stalledTicks = 0;
  let mouthOpen = false;
  const textLength = options.text === undefined ? 0 : Array.from(options.text).length;
  const leadInMs = options.leadInMs ?? 0;
  let complete = false;
  let captionChars = 0;
  let playedMs = 0;

  // The words are not timed, so they are spread evenly over the audio once its length is known.
  const publishCaption = (position: number): void => {
    if (textLength === 0) {
      return;
    }
    playedMs = position;
    const spokenMs = Math.max(0, position - leadInMs);
    const voiceMs = track.durationMs - leadInMs;
    let chars: number;
    if (complete && voiceMs > 0) {
      // The last frames are trailing silence: the sentence is out a little before the audio ends.
      chars = Math.ceil((textLength * spokenMs) / Math.max(1, voiceMs - CAPTION_TAIL_MS));
    } else {
      const guess = options.estimateSpokenText?.(options.text ?? "", spokenMs);
      chars = guess === undefined ? 0 : Array.from(guess).length;
    }
    // Never take back what was shown, and never run ahead of the text.
    chars = Math.min(textLength, Math.max(captionChars, chars));
    if (chars !== captionChars) {
      captionChars = chars;
      feed.publish({ type: "caption", chars });
    }
  };

  const publishMouth = (shape: MouthShape): void => {
    if (shape.open === 0 && !mouthOpen) {
      return;
    }
    mouthOpen = shape.open > 0;
    feed.publish({ type: "mouth", open: round(shape.open), vowels: shape.vowels.map(round) });
  };

  const tick = (): void => {
    const position = options.getPositionMs();
    if (position !== null) {
      // Kept current even with nobody watching, so a viewer who joins now sees the words so far.
      publishCaption(position);
    }
    if (!feed.hasSubscribers()) {
      mouthOpen = false;
      return;
    }
    if (position === null) {
      publishMouth(closedMouth());
      return;
    }
    stalledTicks = position === lastPosition ? stalledTicks + 1 : 0;
    lastPosition = position;
    const shape = stalledTicks >= STALLED_TICKS ? closedMouth() : track.shapeAt(position);
    publishMouth(shape);
    for (const event of options.asm?.advance(shape.open, tickMs) ?? []) {
      feed.publish(event);
    }
  };

  return {
    push(pcm): void {
      track.push(pcm);
    },
    complete(): void {
      complete = true;
    },
    start(): void {
      if (timer) {
        return;
      }
      feed.publish({
        type: "speech",
        speaking: true,
        ...(options.text === undefined ? {} : { text: options.text }),
      });
      if (options.pose !== undefined) {
        feed.publish({ type: "pose", pose: options.pose });
      }
            timer = setInterval(tick, tickMs);
    },
    end(): void {
      if (!timer) {
        return;
      }
      clearInterval(timer);
      timer = null;
      // A reply that played to its end has said everything; one that was cut off stops where it is.
      if (complete && playedMs >= track.durationMs - 2 * CAPTION_TAIL_MS) {
        publishCaption(track.durationMs);
      }
      mouthOpen = true;
      publishMouth(closedMouth());
      feed.publish({ type: "speech", speaking: false });
    },
  };
}
