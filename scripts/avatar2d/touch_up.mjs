// Small corrections to the pictures of the parts in web/debug/avatar2d/, made after
// build_assets.py has written them (needs ImageMagick's `convert`):
//
//   node scripts/avatar2d/touch_up.mjs
//
// - arml.png: the sleeve is a little less blue from the middle of the upper arm to the cuff than
//   toward the body (about 6 of 255), which is seen as an edge where the bent forearm lies over
//   the upper arm. The outer stretch is given the colour of the inner one. The correction is
//   measured from the picture, so running this again changes nothing more.
// - armrd.png and armld.png: above the line of the shoulder, at the corner toward the neck, a
//   small piece of the body was cut out with the arm; its edge is seen as a short upright line
//   on the shoulder of the standing figure. That piece is removed.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const parts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/debug/avatar2d");
const convert = (...args) => execFileSync("convert", args, { encoding: "utf8" });

{
  const file = `${parts}/arml.png`;
  // the mean colour of a plain patch of the sleeve on each side of the edge
  const mean = (x) => convert(file, "-crop", `100x60+${x}+170`, "+repage", "-alpha", "off", "-scale", "1x1", "-format", "%[fx:r] %[fx:g] %[fx:b]", "info:").split(" ").map(Number);
  const inner = mean(480);
  const outer = mean(680);
  const gain = inner.map((value, i) => value / outer[i]);
  // only the cloth (bluer than it is red: not the hand, and hardly the dark lines), from the edge on
  const where = "(u.b>u.r+0.08)*min(1,max(0,(i-590)/60))";
  const args = [file];
  for (const [i, channel] of ["R", "G", "B"].entries()) args.push("-channel", channel, "-fx", `u*(1+${where}*(${gain[i].toFixed(5)}-1))`);
  convert(...args, "+channel", file);
  console.log(`arml.png: outer sleeve by ${gain.map((value) => value.toFixed(3)).join(", ")}`);
}

for (const [name, mirrored] of [["armrd", false], ["armld", true]]) {
  const file = `${parts}/${name}.png`;
  const width = Number(convert(file, "-format", "%w", "info:"));
  // the piece above the line of the shoulder, as it lies in armrd.png
  const piece = [[276, 0], [330, 0], [330, 16], [316, 17], [283, 27], [276, 30]];
  const points = piece.map(([x, y]) => `${mirrored ? width - 1 - x : x},${y}`).join(" ");
  convert(file, "(", "+clone", "-alpha", "transparent", "-fill", "white", "-draw", `polygon ${points}`, ")", "-compose", "DstOut", "-composite", file);
  console.log(`${name}.png: piece above the shoulder removed`);
}
