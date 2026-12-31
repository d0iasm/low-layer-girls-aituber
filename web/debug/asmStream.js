// A stage effect of the avatar panel: while the AI speaks, assembly code streams out of its mouth.
//
// It knows nothing about how the avatar is drawn. Each frame it is told where the mouth is, and
// the bot sends the lines (more of them for a louder voice), which fly out of that point. The bot
// chooses the lines so that the AI knows what came out of its own mouth: see src/asmStream.ts.

const MAX_LIVE = 28;

export function createAsmStream({ layer, toggle }) {
  // The bot decides whether the effect is on (it also tells the AI, and the AI can switch it), and
  // the checkbox asks the bot to change it. ?asm=on or ?asm=off overrides that for one page only.
  const asked = new URLSearchParams(location.search).get("asm");
  const forced = asked === "on" || asked === "off" ? asked === "on" : null;
  let enabled = forced ?? true;
  let anchor = null;
  let side = 1;

  function show() {
    if (toggle) {
      toggle.checked = enabled;
      toggle.disabled = forced !== null;
      if (forced !== null) toggle.title = "このページは URL の asm= で指定されています";
    }
    if (!enabled) layer.replaceChildren();
  }
  toggle?.addEventListener("change", async () => {
    const wanted = toggle.checked;
    try {
      const response = await fetch("api/avatar/effects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ asm: wanted }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      enabled = (await response.json()).asm;
    } catch (error) {
      console.error(error);
    }
    show();
  });
  show();

  function emit(text, anchor, open) {
    const element = document.createElement("span");
    element.className = "asm-line";
    element.textContent = text;
    element.style.left = `${(anchor.x * 100).toFixed(2)}%`;
    element.style.top = `${(anchor.y * 100).toFixed(2)}%`;
    layer.append(element);
    // Out to the sides and upward, alternating left and right, and never straight down: the
    // speech bubble is on the chest.
    side = -side;
    const frame = layer.parentElement?.parentElement ?? layer;
    const reach = Math.min(frame.clientWidth, frame.clientHeight) * (0.3 + 0.2 * Math.random()) * (0.7 + 0.3 * open);
    const angle = (-0.3 + 1.5 * Math.random() ** 1.3);
    const dx = side * Math.cos(angle) * reach;
    const dy = -Math.sin(angle) * reach;
    const tilt = side * (4 - 14 * Math.random());
    const at = (t, scale) =>
      `translate(calc(-50% + ${(dx * t).toFixed(1)}px), calc(-50% + ${(dy * t).toFixed(1)}px)) rotate(${(tilt * t).toFixed(1)}deg) scale(${scale})`;
    const animation = element.animate(
      [
        { transform: at(0, 0.3), opacity: 0 },
        { transform: at(0.3, 1), opacity: 1, offset: 0.18 },
        { transform: at(0.8, 1.05), opacity: 0.9, offset: 0.7 },
        { transform: at(1, 1.1), opacity: 0 },
      ],
      { duration: 1900 + 900 * Math.random(), easing: "cubic-bezier(0.2, 0.6, 0.3, 1)", fill: "forwards" },
    );
    animation.onfinish = animation.oncancel = () => element.remove();
  }

  return {
    get enabled() { return enabled; },
    /** The bot reports whether the effect is on. */
    setEnabled(value) {
      if (forced !== null) return;
      enabled = value;
      show();
    },
    /** Call once per drawn frame with the mouth's place ({x, y} fractions of the layer). */
    place(mouth) {
      anchor = mouth;
    },
    /** A line of code comes out of the mouth, as far as it is open (0..1). */
    emit(text, open = 1) {
      if (!enabled || !anchor || layer.childElementCount >= MAX_LIVE) return;
      emit(text, anchor, open);
    },
  };
}
