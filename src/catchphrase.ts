/**
 * Noa's catchphrase ("それは真だね" / "それは偽だね") and how it is read aloud.
 *
 * A prompt alone did not keep the phrase rare: once it stands in the character prompt and in the
 * conversation log, the reply model opens reply after reply with it. So the code decides when the
 * phrase may be used, tells the model, and takes the phrase out of a reply that uses it anyway.
 */

/** Replies that must pass after a use before the phrase may be used again. */
export const DEFAULT_CATCHPHRASE_MIN_REPLIES = 30;
/** Time that must pass after a use before the phrase may be used again. */
export const DEFAULT_CATCHPHRASE_MIN_INTERVAL_MS = 20 * 60_000;

const FALLBACK_TRUE = "うん、そうだね。";
const FALLBACK_FALSE = "ううん、それは違うと思う。";

// The phrase as a sentence of its own: at the start of the reply or after the end of a sentence.
// A quoted mention (「それは真だね」) is left alone, so Noa can still say what her catchphrase is.
const PHRASE_SENTENCE = /(^|[。．.!！?？\s])それは\s*(真|偽|しん|ぎ|シン|ギ)\s*だね[。．.!！?？、,ー〜~\s]*/gu;

export interface CatchphraseFilterResult {
  text: string;
  /** Whether the reply uses the phrase, after filtering. */
  used: boolean;
  /** Whether the phrase was taken out of the reply. */
  removed: boolean;
}

export interface CatchphraseLimiter {
  isAvailable(): boolean;
  /** The prompt section that tells the model whether the phrase may be used in this reply. */
  describe(): string;
  /**
   * Checks a reply that is about to be spoken. Counts it, and takes the phrase out when it may not
   * be used. Never returns an empty text for a reply that had something to say.
   */
  filter(reply: string): CatchphraseFilterResult;
}

export interface CatchphraseLimiterOptions {
  minReplies?: number;
  minIntervalMs?: number;
  now?: () => number;
}

/** Whether a reply uses the catchphrase as a sentence of its own. */
export function usesCatchphrase(reply: string): boolean {
  PHRASE_SENTENCE.lastIndex = 0;
  return PHRASE_SENTENCE.test(reply);
}

/** Takes the catchphrase out of a reply, keeping the rest. A reply that was only the phrase gets a plain line. */
export function removeCatchphrase(reply: string): string {
  let lastKind = "";
  const rest = reply
    .replace(PHRASE_SENTENCE, (_match, before: string, kind: string) => {
      lastKind = kind;
      return before;
    })
    .trim();
  if (rest !== "") {
    return rest;
  }
  return lastKind === "偽" || lastKind === "ぎ" || lastKind === "ギ" ? FALLBACK_FALSE : FALLBACK_TRUE;
}

/**
 * Limits how often the catchphrase is used. The limiter starts as if the phrase had just been
 * used, so a restart of the bot does not make it available at once.
 */
export function createCatchphraseLimiter(options: CatchphraseLimiterOptions = {}): CatchphraseLimiter {
  const minReplies = options.minReplies ?? DEFAULT_CATCHPHRASE_MIN_REPLIES;
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_CATCHPHRASE_MIN_INTERVAL_MS;
  const now = options.now ?? (() => Date.now());
  let lastUsedAtMs = now();
  let repliesSinceUse = 0;

  const isAvailable = (): boolean =>
    repliesSinceUse >= minReplies && now() - lastUsedAtMs >= minIntervalMs;

  return {
    isAvailable,
    describe(): string {
      return isAvailable()
        ? "今回は口癖を使ってもよい。ただし、技術の話や議論で、相手の主張が正しい・間違っているとはっきり思ったときだけ。相槌、お礼、挨拶、注意されたときの返事には使わない。少しでも迷ったら使わず、普通の言葉で話す。"
        : "今は口癖を使えない（最近使ったばかり）。同意は「うん」「たしかに」「いいね」、反対は「それは違うと思う」のような普通の言葉で言うか、前置きなしで中身から話す。口癖は何かと聞かれて説明するのはかまわない。";
    },
    filter(reply: string): CatchphraseFilterResult {
      if (!usesCatchphrase(reply)) {
        repliesSinceUse += 1;
        return { text: reply, used: false, removed: false };
      }
      if (isAvailable()) {
        lastUsedAtMs = now();
        repliesSinceUse = 0;
        return { text: reply, used: true, removed: false };
      }
      repliesSinceUse += 1;
      return { text: removeCatchphrase(reply), used: false, removed: true };
    },
  };
}

const KANJI = "\\p{Script=Han}々";
// 「偽」「真」 standing alone as a word. Inside another word (偽物, 真偽, 写真) or with okurigana
// (偽る, 真っ赤, 真ん中) the voice already reads them right, so those are left as they are.
const LONE_FALSE = new RegExp(`(?<![${KANJI}])偽(?![${KANJI}るりっられろわ])`, "gu");
const LONE_TRUE = new RegExp(`(?<![${KANJI}])真(?![${KANJI}っん])`, "gu");

/**
 * Rewrites a text for the speech synthesis only, so that the lone words 「偽」 and 「真」 are read
 * "ぎ" and "しん". Left as kanji, the voice reads them "にせ", "うそ" or "せい". What is shown and
 * logged keeps the kanji.
 */
export function toSpokenText(text: string): string {
  return text.replace(LONE_FALSE, "ギ").replace(LONE_TRUE, "シン");
}
