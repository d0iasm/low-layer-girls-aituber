// Gestures that go with what the avatar says, chosen in the page from the text of the reply and
// how far the voice has got in it. Nothing here asks the bot or a model for anything, so a reply
// is not a moment later for it.
//
// A reply is read clause by clause. A clause may get one gesture, made when the voice reaches the
// word that calls for it: a nod for agreeing, a tilt of the head for a question, a small shake for
// "no", a hand for a number or a size, a small wave for a greeting, a hand on the chest for "I".
// Other clauses mostly get nothing, and sometimes a small beat of one hand. A loud moment of the
// voice can add a beat as well. The same gesture is not made twice in a row, gestures keep a
// distance from each other, and their size varies: this avatar is a calm speaker.

const RULES = [
  // [what is made, what calls for it, where in the clause it has to be]
  ["wave", /(こんにちは|こんばんは|おはよう|はじめまして|やっほー|またね|ばいばい|バイバイ|おやすみ|おつかれ|お疲れ|ただいま|よろしく)/, "any"],
  ["nod", /^(うん|はい|そう(だね|そう|です|だよ)|たしかに|確かに|なるほど|わかる|分かる|いいね|それは真|真だね|もちろん|おっけー|オッケー|了解|ありがとう)/, "start"],
  ["shake", /^(ううん|いや|いいえ|違う|ちがう|それは偽|偽だね|だめ|ダメ|ごめん)/, "start"],
  ["open", /(大き|おおき|広|ひろ|たくさん|いっぱい|全部|ぜんぶ|全体|みんな|すごく|とても|めちゃ|いろいろ|色々|ずっと)/, "any"],
  ["count", /([0-9０-９一二三四五六七八九十]+(つ|個|本|回|番|種類|ビット|バイト|段階|倍)|ひとつ|ふたつ|みっつ|まず|次に|つぎに|最後に|ちなみに|ポイント|たとえば|例えば)/, "any"],
  ["chest", /(わたし|私|ノア(は|が|も|の)|自分)/, "any"],
  ["tilt", /(？|\?|かな|だろう|でしょう|ですか|ますか|なの$|のかも|どう(かな|だろ|思う)|なんで|どうして)/, "end"],
];
// Seconds between two gestures at least, and how long after a head gesture the next may come.
const GAP = 1.6;
// How often a plain clause gets a beat of a hand.
const BEAT_CHANCE = 0.3;
// A plain clause shorter than this many characters gets nothing.
const BEAT_LENGTH = 9;

/**
 * @param {{ make: (name: string, options: { amount: number, side: number }) => void, relax: () => void, random?: () => number }} options
 *   `make` makes a gesture on the avatar that is shown, `relax` ends what is being made.
 */
export function createGesturePlanner({ make, relax, random = Math.random }) {
  let cues = [];
  let lastName = "";
  let lastAt = -Infinity;
  let lastSide = 1;
  // a slow and a quick average of the opening of the mouth: the voice is loud when the quick one
  // is well above the slow one
  let level = 0;
  let quick = 0;
  let speaking = false;

  function plan(text) {
    const planned = [];
    let at = 0;
    let previous = "";
    for (const clause of text.split(/(?<=[、。！？!?\n])/)) {
      const start = at;
      at += clause.length;
      const body = clause.replace(/[、。！!\s]+$/, "");
      if (!body) continue;
      let found = null;
      for (const [name, pattern, where] of RULES) {
        const match = pattern.exec(where === "end" ? clause : body);
        if (!match) continue;
        if (where === "end" && name === "tilt" && match.index < clause.length - 8) continue;
        // a head gesture for the end of a clause comes a little before the end
        const position = where === "end" ? Math.max(start, start + clause.length - 5) : start + match.index;
        found = { name, at: position };
        break;
      }
      if (!found && body.length >= BEAT_LENGTH && random() < (clause.includes("！") || clause.includes("!") ? 0.7 : BEAT_CHANCE)) {
        found = { name: "beat", at: start + Math.min(3, body.length - 1) };
      }
      // not the same gesture twice in a row
      if (found && found.name === previous) found = null;
      if (found) {
        planned.push(found);
        previous = found.name;
      }
    }
    return planned;
  }

  function fire(name, now, strength) {
    if (now - lastAt < GAP) return false;
    if (name === lastName && name !== "beat") return false;
    // the size varies, and a loud voice makes it larger
    const amount = Math.min(1, 0.45 + 0.35 * random() + 0.3 * strength);
    let side = lastSide;
    if (name === "beat" || name === "count" || name === "tilt" || name === "shake") side = random() < 0.7 ? 1 - lastSide : lastSide;
    if (name === "wave" || name === "chest") side = 0;
    make(name, { amount, side });
    lastName = name;
    lastAt = now;
    lastSide = side;
    return true;
  }

  return {
    /** The voice starts saying `text`. */
    start(text) {
      cues = plan(String(text ?? ""));
      speaking = true;
    },
    /** The voice has said this many characters of the text. */
    progress(chars, now = performance.now() / 1000) {
      if (!speaking) return;
      while (cues.length > 0 && cues[0].at <= chars) {
        const cue = cues.shift();
        // a cue that the voice is already well past is dropped
        if (cue.at >= chars - 6) fire(cue.name, now, Math.max(0, quick - level));
      }
    },
    /** The opening of the mouth right now (0 to 1), once per frame. */
    voice(open, delta, now = performance.now() / 1000) {
      if (!speaking) return;
      level += (open - level) * Math.min(1, delta / 2.5);
      quick += (open - quick) * Math.min(1, delta / 0.12);
      // a loud moment well into a line, with nothing planned for it: a beat of one hand
      if (quick > 0.62 && quick > level * 1.7 && now - lastAt > GAP * 2.2 && random() < delta * 2.5) fire("beat", now, 1);
    },
    /** The voice stopped, at the end of the line or cut off. */
    stop() {
      if (!speaking) return;
      speaking = false;
      cues = [];
      relax();
    },
    /** For checks: what would be made for a text, and where. */
    plan,
  };
}
