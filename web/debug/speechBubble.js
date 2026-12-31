// The speech bubble of the avatar panel: shows what the AI is saying while it says it.
//
// It knows nothing about how the avatar is drawn (2D or 3D). The bot reports the reply's text when
// it starts to speak and, as playback goes on, how many characters have been spoken; a reply that
// is interrupted simply stops where it was.

const ENABLED_KEY = "noa-debug-avatar-bubble";
// How long the words stay after the voice stops.
const LINGER_MS = 1200;

export function createSpeechBubble({ element, textElement, toggle }) {
  // ?bubble=on or ?bubble=off decides for one page, such as a capture in OBS where there is
  // nothing to click; otherwise the choice made with the checkbox is remembered.
  let enabled = true;
  try { enabled = localStorage.getItem(ENABLED_KEY) !== "0"; } catch {}
  const asked = new URLSearchParams(location.search).get("bubble");
  if (asked === "on" || asked === "off") enabled = asked === "on";

  let chars = [];
  let shown = 0;
  let speaking = false;
  let hideTimer = 0;

  function draw() {
    const visible = enabled && shown > 0 && chars.length > 0;
    element.hidden = !visible;
    if (!visible) return;
    textElement.textContent = chars.slice(0, shown).join("");
    // A long reply keeps its newest words in view.
    textElement.scrollTop = textElement.scrollHeight;
    element.dataset.state = speaking ? "speaking" : "done";
  }

  if (toggle) {
    toggle.checked = enabled;
    toggle.addEventListener("change", () => {
      enabled = toggle.checked;
      try { localStorage.setItem(ENABLED_KEY, enabled ? "1" : "0"); } catch {}
      draw();
    });
  }
  draw();

  return {
    /** The AI starts to speak `text`. */
    start(text) {
      clearTimeout(hideTimer);
      chars = Array.from(text ?? "");
      shown = 0;
      speaking = true;
      draw();
    },
    /** `count` characters have been spoken so far. */
    progress(count) {
      if (!speaking) return;
      shown = Math.max(shown, Math.min(chars.length, count));
      draw();
    },
    /** The voice stopped, at the end of the reply or because it was interrupted. */
    stop() {
      if (!speaking) return;
      speaking = false;
      draw();
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => { chars = []; shown = 0; draw(); }, LINGER_MS);
    },
    /** Nothing is known any more, such as when the connection to the bot is lost. */
    reset() {
      clearTimeout(hideTimer);
      chars = [];
      shown = 0;
      speaking = false;
      draw();
    },
  };
}
