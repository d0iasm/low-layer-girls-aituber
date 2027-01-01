// Measures how wide the sleeve of the arm is seen as the arms go up, on the 2D avatar and
// on sample avatars of avatar/samples/:
//
//   CHROMIUM=/path/to/chromium node scripts/avatar2d/compare/arm_widths.mjs <output folder> [sample ...]
//
// Both arms are held straight at each of a few headings (see HEADINGS). At a few places along the
// upper arm, from the shoulder joint (0) to the elbow (1), it goes out from the line of the arm to
// both sides until the figure ends: "over" is the side away from the body (above a level arm),
// "under" the side toward the body (below a level arm). The distances are in the units of
// meta.json; the samples are made the same size by the distance between the shoulder joints.
// Where the figure does not end within REACH (the body is there), it is written as "body". A
// sleeve is a tube: along the arm and over the headings its width stays much the same, and where
// it narrows as the arm goes up, the cloth is being taken away.
// The output folder gets 2d/<heading>.png and <sample>/<heading>.png, and <heading>_lines.png
// with the line of the arm and the measured distances drawn in.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { serve } from "./serve.mjs";

const [out, ...given] = process.argv.slice(2);
if (!out) throw new Error("usage: arm_widths.mjs <output folder> [sample ...]");
const samples = given.length > 0 ? given : ["9062029997384823765", "8590256991748008892"];
// headings of the upper arm, from hanging to raised (radians from straight down)
const HEADINGS = [0.5, 0.7, 0.9, 1.1, 1.3, 1.57, 1.9, 2.25];
// places along the arm, in parts of the length of the upper arm from the shoulder joint (1 is
// the elbow; the arm is straight, so the places past 1 are on the forearm)
const PLACES = [0.35, 0.5, 0.65, 0.8, 1, 1.3, 1.6, 1.85];
// how far from the line of the arm the figure may go on before it is called the body
const REACH = 70;
const size = [920, 1120];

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
// The widths at each place, from a picture, the view it shows, and the shoulder joint and elbow
// of the right arm (out from the middle and down from the shoulders, in units).
const measure = (page, picture, view, joints) => page.evaluate(async ([picture, view, joints, places, reach, width]) => {
  const image = new Image();
  image.src = picture;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  const alpha = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const scale = width / view[2];
  const middle = width / 2 - view[0] * scale;
  // (the right arm is on the left of the picture)
  const at = ([side, down]) => [middle - side * scale, (down - view[1]) * scale];
  const shoulder = at(joints.shoulder);
  const elbow = at(joints.elbow);
  const long = Math.hypot(elbow[0] - shoulder[0], elbow[1] - shoulder[1]);
  const along = [(elbow[0] - shoulder[0]) / long, (elbow[1] - shoulder[1]) / long];
  // toward the body: a quarter turn from the line of the arm
  const under = [along[1], -along[0]];
  const filled = (x, y) => {
    const px = Math.round(x);
    const py = Math.round(y);
    return px >= 0 && py >= 0 && px < canvas.width && py < canvas.height && alpha[4 * (py * canvas.width + px) + 3] > 127;
  };
  context.strokeStyle = "#f00";
  context.lineWidth = 1;
  const widths = places.map((place) => {
    const from = [shoulder[0] + along[0] * long * place, shoulder[1] + along[1] * long * place];
    return [-1, 1].map((sign) => {
      let far = 0;
      while (far < reach * scale && filled(from[0] + under[0] * sign * far, from[1] + under[1] * sign * far)) far++;
      context.beginPath();
      context.moveTo(from[0], from[1]);
      context.lineTo(from[0] + under[0] * sign * far, from[1] + under[1] * sign * far);
      context.stroke();
      return far >= reach * scale ? null : far / scale;
    });
  });
  context.strokeStyle = "#0a0";
  context.beginPath();
  context.moveTo(shoulder[0], shoulder[1]);
  context.lineTo(elbow[0], elbow[1]);
  context.stroke();
  return { widths, lines: canvas.toDataURL("image/png") };
}, [picture, view, joints, PLACES, REACH, size[0]]);

fs.rmSync(out, { recursive: true, force: true });
const flat = await open(`/compare/avatar2d.html?${query}`);
const taken = [];
for (const heading of HEADINGS) {
  const arm = [heading, heading, 0, 1, 1];
  const { picture, view, joints } = await flat.evaluate((arm) => {
    const picture = window.still(arm, arm);
    const skin = window.view.skins.out;
    const side = window.view.rig.center - skin.shoulder[0];
    // (a raised arm lifts its shoulder: see `lifts` in avatar2d.js)
    const level = Math.min(1, Math.max(0, (arm[0] - 0.28) / (1.6 - 0.28)));
    const ease = Math.min(1, Math.max(0, (arm[0] - 1.3) / (2.5 - 1.3)));
    const lift = 26 * level * (2 - level) + 13 * ease * ease * (3 - 2 * ease);
    const down = skin.shoulder[1] - window.view.skins.down.shoulder[1] - lift;
    return { picture, view: window.state().view, joints: { shoulder: [side, down], elbow: [side + Math.sin(arm[0]) * skin.upperLength, down + Math.cos(arm[0]) * skin.upperLength] } };
  }, arm);
  save(`${out}/2d/${heading}.png`, picture);
  const found = await measure(flat, picture, view, joints);
  save(`${out}/2d/${heading}_lines.png`, found.lines);
  taken.push({ heading, arm, view, widths: found.widths });
}
const told = (widths) => widths.map(([over, under]) => `${over === null ? " body" : over.toFixed(1).padStart(5)}/${under === null ? "body " : under.toFixed(1).padEnd(5)}`).join("  ");
const lines = { "2d": taken.map((entry) => told(entry.widths)) };
for (const sample of samples) {
  const page = await open(`/compare/vrm.html?m=${sample}&${query}`);
  lines[sample] = [];
  for (const { heading, arm, view } of taken) {
    const { picture, joints } = await page.evaluate(([arm, view]) => {
      window.setArms(arm, arm);
      window.settle(90);
      window.setView(...view);
      return { picture: window.shot(), joints: window.joints()[0] };
    }, [arm, view]);
    save(`${out}/${sample}/${heading}.png`, picture);
    const found = await measure(flat, picture, view, joints);
    save(`${out}/${sample}/${heading}_lines.png`, found.lines);
    lines[sample].push(told(found.widths));
  }
  await page.close();
}
console.log(`sleeve of the arm, over/under the line of the arm, at ${PLACES.join(" ")} of the way from the shoulder joint to the elbow (units of meta.json)`);
for (const [n, heading] of HEADINGS.entries()) {
  console.log(`arms at ${heading.toFixed(2)}`);
  for (const name of Object.keys(lines)) console.log(`  ${name.padEnd(20)} ${lines[name][n]}`);
}
await browser.close();
server.close();
