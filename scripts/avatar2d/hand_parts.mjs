// Makes the pictures of the hand of the 2D avatar, one for each side it can be seen from:
//
//   node scripts/avatar2d/hand_parts.mjs            (needs ImageMagick)
//
// handpalm.png, handback.png, handedge.png (seen from the side of the little finger) and the
// half-open handhalfpalm.png and handhalfback.png are cut from the drawings in avatar/2d-src/hands/,
// which were drawn on a green ground (the requests are in avatar/2d-src/hands/README.md). All
// are of the right hand with the fingers pointing up, at the scale of meta.json, on a canvas of
// SIZE units with the wrist (where the hand leaves the cuff) at WRIST; a piece of the forearm goes on
// below it, to lie under the cuff.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const parts = path.join(root, "web/debug/avatar2d");
const meta = JSON.parse(fs.readFileSync(path.join(parts, "meta.json"), "utf8"));
const scale = meta.scale;
// the canvas and the place of the wrist on it, in units (see HAND in avatar2d.js)
const SIZE = [72, 104];
const WRIST = [36, 70];
// the length of the hand from the wrist to the fingertips, as the held-out arm is drawn
const LENGTH = Math.hypot(meta.rig.arm.tip[0] - meta.rig.arm.wrist[0], meta.rig.arm.tip[1] - meta.rig.arm.wrist[1]);
// how far down the drawings the crease of the wrist is, from the fingertips to the lower end
const CREASE = 0.81;
// how far below the wrist the forearm goes on, in units
const BELOW = 34;
// for the hand of the standing drawing: the row where it leaves the cuff (HAND.base in avatar2d.js)
const BASE = 90;
const work = fs.mkdtempSync(path.join(os.tmpdir(), "hands-"));
const magick = (...args) => execFileSync("convert", args, { maxBuffer: 1 << 28 });
const size = (file) => execFileSync("identify", ["-format", "%w %h", file]).toString().split(" ").map(Number);
const read = (file) => { const [w, h] = size(file); return { w, h, data: new Uint8Array(magick(file, "-depth", "8", "rgba:-")) }; };
const write = (file, { w, h, data }) => { const raw = path.join(work, "raw.rgba"); fs.writeFileSync(raw, data); magick("-size", `${w}x${h}`, "-depth", "8", `rgba:${raw}`, file); };
// the part of a picture that is not empty
const filled = ({ w, h, data }) => {
  let left = w, right = -1, top = h, bottom = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[4 * (y * w + x) + 3] > 40) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
  return { left, right, top, bottom };
};
// puts a picture on the canvas: `top` and `crease` are the rows of the fingertips and the wrist,
// `middle` the column of the middle of the wrist
const place = (file, picture, top, crease, middle, long = LENGTH, wrist = WRIST[1]) => {
  const source = path.join(work, "source.png");
  write(source, picture);
  const zoom = (long * scale) / (crease - top);
  magick("-size", `${SIZE[0] * scale}x${SIZE[1] * scale}`, "xc:none", "(", source, "-filter", "Lanczos", "-resize", `${zoom * 100}%`, ")", "-geometry", `+${Math.round(WRIST[0] * scale - middle * zoom)}+${Math.round(wrist * scale - crease * zoom)}`, "-composite", file);
};

// (the half-open hands have shorter fingers: they are made as large as the open ones by the
// width of the wrist, with the wrist at the same place)
let wristWide = 0;
for (const name of ["palm", "back", "edge", "halfpalm", "halfback"]) {
  const picture = read(path.join(root, `avatar/2d-src/hands/${name}.jpg`));
  const { w, h, data } = picture;
  // the green ground is taken out, and its colour out of the pixels along the outline
  for (let k = 0; k < w * h * 4; k += 4) {
    const green = data[k + 1] - Math.max(data[k], data[k + 2]);
    const seen = Math.min(1, Math.max(0, 1 - (green - 24) / 72));
    data[k + 3] = Math.round(255 * seen);
    if (green > 0) data[k + 1] = Math.max(data[k], data[k + 2]);
  }
  const box = filled(picture);
  const crease = box.top + (box.bottom - box.top) * CREASE;
  // the middle of the wrist, a little above the lower end
  const row = box.bottom - Math.round((box.bottom - box.top) * 0.04);
  let left = w, right = -1;
  for (let x = 0; x < w; x++) if (data[4 * (row * w + x) + 3] > 127) { left = Math.min(left, x); right = Math.max(right, x); }
  // The forearm goes on below the drawing as far as BELOW, as its last rows are: it lies under
  // the cuff, which is some way up the forearm from the wrist.
  const rows = Math.ceil(crease + (BELOW / LENGTH) * (crease - box.top));
  const longer = { w, h: rows, data: new Uint8Array(w * rows * 4) };
  for (let y = 0; y < rows; y++) {
    const from = Math.min(y, row);
    longer.data.set(data.subarray(from * w * 4, (from + 1) * w * 4), y * w * 4);
  }
  if (name === "palm") wristWide = ((right - left) * LENGTH) / (crease - box.top);
  const long = name.startsWith("half") ? ((crease - box.top) * wristWide) / (right - left) : LENGTH;
  place(path.join(parts, `hand${name}.png`), longer, box.top, crease, (left + right) / 2, long);
}

// The hand seen from the side of the thumb is the hand of the standing drawing, as it hangs from
// the cuff of web/debug/avatar2d/armrd.png: an arm that leaves the side has the hand it had.
// avatar2d.js makes the hand LARGER from its fingertips, so it is put here that much smaller,
// with its fingertips where those of the other pictures are: it is then seen at its own size.
{
  const LARGER = 1.22;
  const box = meta.parts.armrd;
  const arm = meta.rig.armDown;
  const turned = path.join(work, "turned.png");
  magick(path.join(parts, "armrd.png"), "-rotate", "180", turned);
  const picture = read(turned);
  const { w, h, data } = picture;
  const per = w / box.w;
  // (after the turn the fingers point up and the cuff is below the hand)
  const cloth = (k) => data[k + 3] >= 128 && data[k + 2] > data[k] + 12 && data[k] + data[k + 1] + data[k + 2] > 450;
  const line = Math.round(2.5 * per);
  const wristRow = h - (arm.wrist[1] - box.y) * per;
  const tipRow = h - (arm.tip[1] - box.y) * per;
  const skin = (k) => data[k + 3] > 127 && data[k] > data[k + 2] + 8 && data[k] > 200;
  // In each column, what is above the cloth of the cuff and the line round it is the hand. The
  // cloth is looked for from the cuff up as far as the skin: the shade between the fingers has
  // the colour of the cloth.
  let cuffTop = h;
  const first = new Int32Array(w).fill(-1);
  for (let x = 0; x < w; x++) {
    for (let y = h - 1; y >= 0; y--) { const k = 4 * (y * w + x); if (skin(k)) break; if (cloth(k)) first[x] = y; }
    if (first[x] >= 0) cuffTop = Math.min(cuffTop, first[x]);
  }
  for (let x = 0; x < w; x++) {
    const end = (first[x] >= 0 && first[x] < wristRow + 8 * per ? first[x] : cuffTop) - line;
    for (let y = Math.max(0, end); y < h; y++) data[4 * (y * w + x) + 3] = 0;
  }
  // The soft end of the line round the cuff is left just above that. From a little above it on,
  // a wrist is drawn for the hand, which the standing drawing has inside its cuff: skin between
  // two lines, as wide as the hand is there. The row where that begins is put at BASE.
  // (the lowest row with skin across it, and a little above it)
  let lowest = 0;
  for (let y = 0; y < h; y++) { let count = 0; for (let x = 0; x < w; x++) if (skin(4 * (y * w + x))) count++; if (count > 8 * per) lowest = y; }
  const base = lowest - Math.round(3 * per);
  let left = w, right = -1;
  for (let x = 0; x < w; x++) if (skin(4 * (base * w + x))) { left = Math.min(left, x); right = Math.max(right, x); }
  const lineWide = Math.round(1.1 * per);
  left -= lineWide;
  right += lineWide;
  const rows = base + Math.round(40 * per);
  const longer = { w, h: rows, data: new Uint8Array(w * rows * 4) };
  longer.data.set(data.subarray(0, (base + 1) * w * 4));
  // (each column goes on down as it is at that row, so the skin and the lines keep their colours)
  for (let y = base + 1; y < rows; y++) {
    for (let x = left; x <= right; x++) {
      // (a gap between the fingers at that row is not a gap in the wrist)
      const inside = x >= left + lineWide && x <= right - lineWide;
      const from = inside && !skin(4 * (base * w + x)) ? 4 * (base * w + left + lineWide + 2) : 4 * (base * w + x);
      longer.data.set(data.subarray(from, from + 4), 4 * (y * w + x));
    }
  }
  const found = filled(longer);
  const long = (base - found.top) / per / LARGER;
  place(path.join(parts, "handside.png"), longer, found.top, base, (left + right) / 2, long, BASE);
  console.log(`the standing hand is ${((found.right - found.left + 1) / per).toFixed(1)} units wide and ${((base - found.top) / per).toFixed(1)} long`);
}
fs.rmSync(work, { recursive: true, force: true });
console.log("hand pictures written");
