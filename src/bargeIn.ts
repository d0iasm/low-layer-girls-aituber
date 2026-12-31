import type { ActiveSpeechSnapshot } from "./voiceLogger.js";

// How much of an ongoing utterance is transcribed to tell speech from laughter.
const SNAPSHOT_MAX_SECONDS = 3;
// Only utterances whose voice was heard this recently count as overlapping the playback.
const SNAPSHOT_RECENT_MS = 300;
const DEFAULT_CONFIRM_TIMEOUT_MS = 2_000;

const BRACKETED_NOTE = /[(（\[［【<＜][^)）\]］】>＞]*[)）\]］】>＞]/g;
const PUNCTUATION = /[\s、。，．,.!！?？…・「」『』"'’”-]/g;
const LAUGHTER_ONLY = /^(?:[はハひヒふフへヘほホあアえエっッーｰ〜~wｗ笑]|ha|he|hi|ho)+$/i;

/**
 * True when a transcript holds no words: it is empty, or it only spells out laughter or a breath.
 */
export function isNonSpeechTranscript(text: string): boolean {
  const stripped = text.replace(BRACKETED_NOTE, "").replace(PUNCTUATION, "");
  return stripped === "" || LAUGHTER_ONLY.test(stripped);
}

export interface BargeInConfirmerOptions {
  snapshotActiveSpeech: (maxSeconds: number, recentMs: number) => ActiveSpeechSnapshot[];
  transcribe: (pcm48kMono: Buffer, signal: AbortSignal) => Promise<string>;
  /** Identifies the reply being played, or null when nothing is playing. */
  getPlaybackId: () => number | null;
  /** Stops the playback. Returns false when there was nothing to stop. */
  interrupt: () => boolean;
  onYield?: (reason: string) => void;
  onIgnore?: (speakers: string[]) => void;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface BargeInConfirmer {
  /** Call when sustained voice overlaps the playback. Resolves once the decision is made. */
  handleSustainedVoice(): Promise<void>;
}

/**
 * Decides whether sustained voice during playback is someone talking (yield) or only laughter
 * and other wordless noise (keep talking), by transcribing what has been said so far.
 */
export function createBargeInConfirmer(options: BargeInConfirmerOptions): BargeInConfirmer {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONFIRM_TIMEOUT_MS;
  let checking = false;

  const yieldFloor = (playbackId: number, reason: string): void => {
    if (options.getPlaybackId() === playbackId && options.interrupt()) {
      options.onYield?.(reason);
    }
  };

  return {
    async handleSustainedVoice(): Promise<void> {
      const playbackId = options.getPlaybackId();
      if (checking || playbackId === null || options.signal?.aborted) {
        return;
      }
      const snapshots = options.snapshotActiveSpeech(SNAPSHOT_MAX_SECONDS, SNAPSHOT_RECENT_MS);
      if (snapshots.length === 0) {
        yieldFloor(playbackId, "speech");
        return;
      }

      checking = true;
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      try {
        // Yield as soon as any one speaker turns out to be talking.
        const heard = await new Promise<string | null>((resolve) => {
          let remaining = snapshots.length;
          for (const snapshot of snapshots) {
            options.transcribe(snapshot.pcm48kMono, signal).then(
              (text) => {
                remaining -= 1;
                if (!isNonSpeechTranscript(text)) {
                  resolve(text);
                } else if (remaining === 0) {
                  resolve(null);
                }
              },
              () => {
                // When unsure whether it was speech, give way.
                resolve("");
              },
            );
          }
        });
        if (options.signal?.aborted) {
          return;
        }
        if (heard === null) {
          if (options.getPlaybackId() === playbackId) {
            options.onIgnore?.(snapshots.map((snapshot) => snapshot.speaker));
          }
          return;
        }
        yieldFloor(playbackId, heard === "" ? "unconfirmed" : "speech");
      } finally {
        checking = false;
      }
    },
  };
}
