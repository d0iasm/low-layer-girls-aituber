// Looks for places where the picture beside the hood changes suddenly while the arms go up, on
// the 2D avatar: a piece of a drawing that shows for a moment, or an edge that jumps.
//
//   CHROMIUM=/path/to/chromium node scripts/avatar2d/compare/hood_steps.mjs <output folder>
//
// Both arms are held straight at headings from 0 to 2.25 in steps of 0.02. At each, the part of
// the picture on both sides of the hood (see BOX) is taken at the same place and size, on white,
// and compared with the one before: the change is the mean difference of the colours, in parts
// of a thousand of the full range. A smooth movement gives changes that rise and fall slowly; a
// step whose change is more than SUDDEN times the middle value of the steps near it is written
// as sudden.
//
// A piece that comes out slowly changes nothing suddenly, so the outline is looked at too: just
// beside the hood and above the shoulder (see EDGE), going in along each row of the picture
// from the outside, a whole shoulder is met once and not left again. Rows where the figure is
// entered more than once have a piece standing out with a gap behind it; their number is
// written as "loose", in units of height for the two sides together. The standing figure has
// some (the hair beside the hood), and a shoulder that stands higher than where it meets the
// hood has a few more; a heading with more than LOOSE above the standing figure's is written as
// loose. (A heading of the first version of the hanging drawing's lift, whose end stood out
// beside the hood, had 11 more; a body's shoulder corner lowered too early had 25 more.) This is
// done up to the heading LEVEL: above it the arm itself is over the hood, with the gap between
// them behind it.
// The output folder gets <heading>.png for each heading and steps.txt.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { serve } from "./serve.mjs";

const [out] = process.argv.slice(2);
if (!out) throw new Error("usage: hood_steps.mjs <output folder>");
const STEP = 0.02;
const LAST = 2.25;
// The part beside the hood, on each side: from and to how far from the middle of the figure, and
// from and to how far below the shoulder joints (negative: above), in the units of meta.json.
const BOX = { side: [40, 150], below: [-100, 30] };
// where the outline is looked at, in the same way
const EDGE = { side: [50, 110], below: [-80, -30] };
// the most loose rows above the standing figure's that are let pass, and up to which heading
const LOOSE = 6;
const LEVEL = 1.4;
// picture points for a unit
const ZOOM = 3;
// how many times the middle value of the nearby steps a change must be to be called sudden,
// how many steps to each side are nearby, and the least change that counts at all
const SUDDEN = 2;
const NEAR = 6;
const LEAST = 0.3;
const size = [920, 1120];

const { server, origin } = await serve();
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || undefined,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const page = await browser.newPage();
page.on("pageerror", (error) => console.error(error.message));
await page.goto(`${origin}/compare/avatar2d.html?w=${size[0]}&h=${size[1]}`);
await page.waitForFunction("window.ready", null, { timeout: 120000 });

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const headings = [];
for (let n = 0; n * STEP <= LAST + 1e-9; n++) headings.push(Math.round(n * STEP * 100) / 100);
const changes = [];
const loose = [];
for (const heading of headings) {
  const arm = [heading, heading, 0, 1, 1];
  // The page keeps the last part it cut out, and gives the change from it with the new one.
  const { picture, change, loose: found } = await page.evaluate(async ([arm, box, zoom, width, edge]) => {
    const image = new Image();
    image.src = window.still(arm, arm);
    await image.decode();
    const view = window.state().view;
    const scale = width / view[2];
    const middle = width / 2 - view[0] * scale;
    const wide = (box.side[1] - box.side[0]) * zoom;
    const high = (box.below[1] - box.below[0]) * zoom;
    const canvas = document.createElement("canvas");
    canvas.width = 2 * wide;
    canvas.height = high;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const top = (box.below[0] - view[1]) * scale;
    const tall = (box.below[1] - box.below[0]) * scale;
    const across = (box.side[1] - box.side[0]) * scale;
    context.drawImage(image, middle - box.side[1] * scale, top, across, tall, 0, 0, wide, high);
    context.drawImage(image, middle + box.side[0] * scale, top, across, tall, wide, 0, wide, high);
    // (the outline, from the picture as it is, without the white behind it)
    const cut = document.createElement("canvas");
    cut.width = (edge.side[1] - edge.side[0]) * zoom;
    cut.height = (edge.below[1] - edge.below[0]) * zoom;
    const cutContext = cut.getContext("2d", { willReadFrequently: true });
    let loose = 0;
    for (const sign of [-1, 1]) {
      cutContext.clearRect(0, 0, cut.width, cut.height);
      const left = sign < 0 ? middle - edge.side[1] * scale : middle + edge.side[0] * scale;
      cutContext.drawImage(image, left, (edge.below[0] - view[1]) * scale, (edge.side[1] - edge.side[0]) * scale, (edge.below[1] - edge.below[0]) * scale, 0, 0, cut.width, cut.height);
      const alpha = cutContext.getImageData(0, 0, cut.width, cut.height).data;
      for (let y = 0; y < cut.height; y++) {
        let entered = 0;
        let inside = false;
        for (let x = 0; x < cut.width; x++) {
          const here = alpha[4 * (y * cut.width + x) + 3] > 127;
          if (here && !inside) entered++;
          inside = here;
        }
        if (entered > 1) loose++;
      }
    }
    const now = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let change = null;
    if (window.before) {
      let sum = 0;
      for (let k = 0; k < now.length; k += 4) sum += Math.abs(now[k] - window.before[k]) + Math.abs(now[k + 1] - window.before[k + 1]) + Math.abs(now[k + 2] - window.before[k + 2]);
      change = (sum / (now.length / 4) / 3 / 255) * 1000;
    }
    window.before = now;
    return { picture: canvas.toDataURL("image/png"), change, loose: loose / zoom };
  }, [arm, BOX, ZOOM, size[0], EDGE]);
  fs.writeFileSync(path.join(out, `${heading.toFixed(2)}.png`), Buffer.from(picture.split(",")[1], "base64"));
  changes.push(change);
  loose.push(found);
}
await browser.close();
server.close();

const lines = [`change beside the hood from one heading to the next (steps of ${STEP}), in parts of a thousand; "sudden": more than ${SUDDEN} times the middle value of the ${NEAR} steps to each side`];
const sudden = [];
for (let n = 1; n < headings.length; n++) {
  const near = [];
  for (let m = Math.max(1, n - NEAR); m <= Math.min(headings.length - 1, n + NEAR); m++) if (m !== n) near.push(changes[m]);
  near.sort((a, b) => a - b);
  const middle = near[Math.floor(near.length / 2)];
  const much = changes[n] > LEAST && changes[n] > SUDDEN * middle;
  if (much) sudden.push(headings[n]);
  lines.push(`${headings[n - 1].toFixed(2)} -> ${headings[n].toFixed(2)}  ${changes[n].toFixed(2).padStart(6)}  (nearby ${middle.toFixed(2)})  loose ${loose[n].toFixed(1).padStart(5)}${much ? "  sudden" : ""}${headings[n] <= LEVEL && loose[n] - loose[0] > LOOSE ? "  loose" : ""}`);
}
lines.push(sudden.length > 0 ? `sudden at ${sudden.map((heading) => heading.toFixed(2)).join(", ")}` : "no sudden change");
const standing = headings.filter((heading, n) => heading <= LEVEL && loose[n] - loose[0] > LOOSE);
const mostLoose = Math.max(...headings.map((heading, n) => (heading <= LEVEL ? loose[n] - loose[0] : 0)));
lines.push(`most loose rows above the standing figure's, up to ${LEVEL}: ${mostLoose.toFixed(1)}`);
lines.push(standing.length > 0 ? `loose pieces at ${standing.map((heading) => heading.toFixed(2)).join(", ")}` : "no loose piece");
fs.writeFileSync(path.join(out, "steps.txt"), lines.join("\n") + "\n");
console.log(lines[lines.length - 3]);
console.log(lines[lines.length - 2]);
console.log(lines[lines.length - 1]);
const most = headings.map((heading, n) => [heading, changes[n] ?? 0]).sort((a, b) => b[1] - a[1]).slice(0, 5);
console.log(`largest changes: ${most.map(([heading, change]) => `${heading.toFixed(2)} (${change.toFixed(2)})`).join(", ")}`);
