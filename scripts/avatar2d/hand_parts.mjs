// Makes the pictures of the hand of the 2D avatar, one for each side it can be seen from:
//
//   node scripts/avatar2d/hand_parts.mjs            (needs ImageMagick)
//
// handpalm.png, handback.png, handside.png (seen from the side of the thumb) and handedge.png
// (seen from the side of the little finger) are cut from the drawings in avatar/2d-src/hands/,
// which were drawn on a green ground (the requests are in avatar/2d-src/hands/README.md). All
// are of the right hand with the fingers pointing up, at the scale of meta.json, on a canvas of
// SIZE units with the wrist (where the hand leaves the cuff) at WRIST; a piece of the forearm goes on below it, to lie under the cuff.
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
const place = (file, picture, top, crease, middle) => {
  const source = path.join(work, "source.png");
  write(source, picture);
  const zoom = (LENGTH * scale) / (crease - top);
  magick("-size", `${SIZE[0] * scale}x${SIZE[1] * scale}`, "xc:none", "(", source, "-filter", "Lanczos", "-resize", `${zoom * 100}%`, ")", "-geometry", `+${Math.round(WRIST[0] * scale - middle * zoom)}+${Math.round(WRIST[1] * scale - crease * zoom)}`, "-composite", file);
};

for (const name of ["palm", "back", "side", "edge"]) {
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
  place(path.join(parts, `hand${name}.png`), longer, box.top, crease, (left + right) / 2);
}

fs.rmSync(work, { recursive: true, force: true });
console.log("hand pictures written");
