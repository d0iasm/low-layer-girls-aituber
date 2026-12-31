// Measures how the side of the body, from under the arm to the waist, moves out as the arms are
// raised, on the 2D avatar and on sample avatars of avatar/samples/:
//
//   CHROMIUM=/path/to/chromium node scripts/avatar2d/compare/sides.mjs <output folder> [sample ...]
//
// Both arms are held straight at each of a few headings (see HEADINGS). At a few depths below the
// shoulder joints it finds how far from the middle of the figure the outline is, in parts of the
// distance from the middle to a shoulder joint (the two figures are made the same size by that
// distance). A row that the arm itself crosses has no side to measure and is written as "arm".
// The output folder gets 2d/<heading>.png and <sample>/<heading>.png.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { serve } from "./serve.mjs";

const [out, ...given] = process.argv.slice(2);
if (!out) throw new Error("usage: sides.mjs <output folder> [sample ...]");
const samples = given.length > 0 ? given : ["9062029997384823765", "8590256991748008892"];
// headings of the upper arm, from hanging to raised (radians from straight down)
const HEADINGS = [0.28, 0.6, 0.9, 1.2, 1.57, 1.9, 2.25];
// depths below the shoulder joints, in parts of the distance from the middle to a joint
const DEPTHS = [0.5, 0.75, 1, 1.25, 1.5, 2];
// that distance in the units of meta.json (vrm.html makes the samples this wide)
const HALF = 80;
// an outline farther out than this is the arm
const ARM = 2.2;
const size = [460, 560];

const { server, origin } = await serve();
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || undefined,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const query = `w=${size[0]}&h=${size[1]}`;
const open = async (url) => {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error.message));
  await page.goto(origin + url);
  await page.waitForFunction("window.ready", null, { timeout: 120000 });
  return page;
};
const save = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(data.split(",")[1], "base64"));
};
// How far out the outline is on each side at each depth, from a picture and the view it shows.
const measure = (page, picture, view) => page.evaluate(async ([picture, view, depths, half, width]) => {
  const image = new Image();
  image.src = picture;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const scale = width / view[2];
  const middle = Math.round(width / 2 - view[0] * scale);
  return depths.map((depth) => {
    const y = Math.round((depth * half - view[1]) * scale);
    if (y < 0 || y >= canvas.height) return null;
    const row = context.getImageData(0, y, canvas.width, 1).data;
    return [-1, 1].map((sign) => {
      let x = middle;
      while (x >= 0 && x < canvas.width && row[4 * x + 3] > 127) x += sign;
      return Math.abs(x - middle) / scale / half;
    });
  });
}, [picture, view, DEPTHS, HALF, size[0]]);

fs.rmSync(out, { recursive: true, force: true });
const flat = await open(`/compare/avatar2d.html?${query}`);
const taken = [];
for (const heading of HEADINGS) {
  const arm = [heading, heading, 0, 1, 1];
  const { picture, view } = await flat.evaluate((arm) => ({ picture: window.still(arm, arm), view: window.state().view }), arm);
  save(`${out}/2d/${heading}.png`, picture);
  taken.push({ heading, arm, view, sides: await measure(flat, picture, view) });
}
const told = (sides) => sides.map((pair) => {
  if (!pair) return "  -  ";
  const mean = (pair[0] + pair[1]) / 2;
  return mean > ARM ? " arm " : mean.toFixed(2).padStart(5);
}).join(" ");
const lines = { "2d": taken.map((entry) => told(entry.sides)) };
for (const sample of samples) {
  const page = await open(`/compare/vrm.html?m=${sample}&${query}`);
  lines[sample] = [];
  for (const { heading, arm, view } of taken) {
    const picture = await page.evaluate(([arm, view]) => {
      window.setArms(arm, arm);
      window.settle(90);
      window.setView(...view);
      return window.shot();
    }, [arm, view]);
    save(`${out}/${sample}/${heading}.png`, picture);
    lines[sample].push(told(await measure(flat, picture, view)));
  }
  await page.close();
}
console.log(`outline from the middle, in parts of the distance to a shoulder joint, at depths ${DEPTHS.join(" ")} below the joints`);
for (const [n, heading] of HEADINGS.entries()) {
  console.log(`arms at ${heading.toFixed(2)}`);
  for (const name of Object.keys(lines)) console.log(`  ${name.padEnd(20)} ${lines[name][n]}`);
}
await browser.close();
server.close();
