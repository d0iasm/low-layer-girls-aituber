// Zoom and pan of the avatar panel. It moves and resizes the element that holds the canvases, so
// it works the same for any way of drawing the avatar (2D or 3D) and the drawing code only has to
// follow the size of that element.

const ZOOM_KEY = "noa-debug-avatar-zoom";
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 6;
const STEP = 1.25;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const number = (value, fallback) => (Number.isFinite(Number(value)) && value !== null && value !== "" ? Number(value) : fallback);

/**
 * `scale` is the magnification; `x` and `y` shift the avatar right and down, in fractions of the
 * panel's width and height (0 keeps the middle of the avatar in the middle of the panel).
 */
export function createAvatarZoom({ stage, content, zoomIn, zoomOut, reset, label, ignore }) {
  let state = { scale: 1, x: 0, y: 0 };
  const normalize = (value) => {
    const scale = clamp(number(value?.scale, 1), MIN_ZOOM, MAX_ZOOM);
    // The avatar may be pushed around, but never entirely out of the panel.
    const reach = scale / 2 + 0.4;
    return { scale, x: clamp(number(value?.x, 0), -reach, reach), y: clamp(number(value?.y, 0), -reach, reach) };
  };
  try { state = normalize(JSON.parse(localStorage.getItem(ZOOM_KEY) ?? "null")); } catch {}
  // ?zoom=2&x=0&y=0.3 decides for one page, such as a capture in OBS where there is nothing to
  // click. A page opened that way does not overwrite the remembered choice.
  const params = new URLSearchParams(location.search);
  const fromUrl = ["zoom", "x", "y"].some((name) => params.has(name));
  if (fromUrl) {
    state = normalize({ scale: params.get("zoom"), x: params.get("x"), y: params.get("y") });
  }

  function apply(save = true) {
    const { scale, x, y } = state;
    content.style.width = `${scale * 100}%`;
    content.style.height = `${scale * 100}%`;
    content.style.left = `${(0.5 - scale / 2 + x) * 100}%`;
    content.style.top = `${(0.5 - scale / 2 + y) * 100}%`;
    if (label) label.textContent = `${Math.round(scale * 100)}%`;
    if (reset) reset.disabled = scale === 1 && x === 0 && y === 0;
    if (save && !fromUrl) {
      try { localStorage.setItem(ZOOM_KEY, JSON.stringify(state)); } catch {}
    }
  }

  /** Zooms while keeping the point at (px, py), in fractions of the panel, where it is. */
  function zoomAt(scale, px = 0.5, py = 0.5) {
    const next = clamp(scale, MIN_ZOOM, MAX_ZOOM);
    const left = 0.5 - state.scale / 2 + state.x;
    const top = 0.5 - state.scale / 2 + state.y;
    const cx = (px - left) / state.scale;
    const cy = (py - top) / state.scale;
    state = normalize({ scale: next, x: px - cx * next - 0.5 + next / 2, y: py - cy * next - 0.5 + next / 2 });
    apply();
  }

  stage.addEventListener("wheel", (event) => {
    event.preventDefault();
    const box = stage.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    const factor = Math.exp(-clamp(event.deltaY, -120, 120) / 400);
    zoomAt(state.scale * factor, (event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
  }, { passive: false });

  let drag = null;
  stage.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || (ignore && event.target.closest(ignore))) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, from: state };
    stage.setPointerCapture(event.pointerId);
    stage.dataset.dragging = "";
  });
  stage.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const box = stage.getBoundingClientRect();
    state = normalize({
      scale: drag.from.scale,
      x: drag.from.x + (event.clientX - drag.x) / box.width,
      y: drag.from.y + (event.clientY - drag.y) / box.height,
    });
    apply(false);
  });
  const endDrag = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    drag = null;
    delete stage.dataset.dragging;
    apply();
  };
  stage.addEventListener("pointerup", endDrag);
  stage.addEventListener("pointercancel", endDrag);

  zoomIn?.addEventListener("click", () => zoomAt(state.scale * STEP));
  zoomOut?.addEventListener("click", () => zoomAt(state.scale / STEP));
  reset?.addEventListener("click", () => { state = { scale: 1, x: 0, y: 0 }; apply(); });
  apply(false);

  return { get state() { return state; }, zoomAt };
}
