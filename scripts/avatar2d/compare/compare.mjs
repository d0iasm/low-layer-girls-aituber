// Takes the 2D avatar and sample avatars of avatar/samples/ through the same motion of the arms
// and writes a picture of each for every frame, so the two can be looked at side by side:
//
//   CHROMIUM=/path/to/chromium node scripts/avatar2d/compare/compare.mjs <output folder> [scenario.json] [sample ...]
//
// The 2D avatar makes the gestures and poses of the scenario as it would while talking. For each
// frame, the five numbers of each of its arms (see avatar2d.js) are given to the sample avatars,
// which point their bones the same way, and the view of the 2D avatar is given to their camera.
// The output folder gets 2d/NNNN.png, <sample>/NNNN.png and states.json. At the end it prints how
// far the elbow and the fingertips of the 2D avatar are from those of each sample, in parts of the
// length of the arm (the figures do not have the same proportions, so a few hundredths remain).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { serve } from "./serve.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const [out, scenarioFile = `${here}/scenario.json`, ...given] = process.argv.slice(2);
if (!out) throw new Error("usage: compare.mjs <output folder> [scenario.json] [sample ...]");
// the two samples that wear something like a hoodie: the red hoodie and AvatarSample_A
const samples = given.length > 0 ? given : ["9062029997384823765", "8590256991748008892"];
const { events, seconds, fps = 30, size = [460, 560] } = JSON.parse(fs.readFileSync(scenarioFile, "utf8"));

const { server, origin } = await serve();
// software rendering, so it runs where there is no GPU
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || undefined,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const save = (file, data) => fs.writeFileSync(file, Buffer.from(data.split(",")[1], "base64"));
const numbered = (n) => `${String(n).padStart(4, "0")}.png`;
const query = `w=${size[0]}&h=${size[1]}`;
const open = async (url) => {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error.message));
  await page.goto(origin + url);
  await page.waitForFunction("window.ready", null, { timeout: 120000 });
  return page;
};

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(`${out}/2d`, { recursive: true });
const states = [];
{
  const page = await open(`/compare/avatar2d.html?${query}`);
  await page.evaluate(() => { for (let i = 0; i < 60; i++) window.step(1 / 60); });
  const pending = [...events];
  for (let n = 0; n < seconds * fps; n++) {
    while (pending.length > 0 && pending[0][0] <= n / fps) {
      const [, kind, name, options] = pending.shift();
      await page.evaluate(([kind, name, options]) => {
        if (kind === "gesture") window.view.gesture(name, options ?? {});
        else if (kind === "pose") window.view.setPose(name);
        else window.view.relax();
      }, [kind, name, options]);
    }
    const { picture, state } = await page.evaluate((frame) => {
      window.step(frame / 2);
      return { picture: window.step(frame / 2), state: window.state() };
    }, 1 / fps);
    save(`${out}/2d/${numbered(n)}`, picture);
    states.push(state);
  }
  await page.close();
}
fs.writeFileSync(`${out}/states.json`, JSON.stringify(states));
// How much the width of a hand as it is drawn changes from one frame to the next, at most.
{
  let most = [0, 0];
  for (let n = 1; n < states.length; n++) {
    for (const i of [0, 1]) {
      const [before, now] = [states[n - 1].hands[i].wide, states[n].hands[i].wide];
      if (before !== null && now !== null && Math.abs(now - before) > most[0]) most = [Math.abs(now - before), n];
    }
  }
  console.log(`2d: the width of a hand changes by at most ${most[0].toFixed(2)} of its full width in a frame (at ${(most[1] / fps).toFixed(2)} s)`);
}
// The picture of a hand has a piece of the forearm below the wrist, which has to end under the
// part of the sleeve that is drawn again over the hand: else skin is seen on the sleeve.
{
  const short = states.flatMap((state) => state.hands.map((hand) => hand.covered)).filter((value) => value !== null);
  if (short.length > 0) console.log(`2d: the picture of a hand ends at least ${Math.min(...short).toFixed(1)} units inside the part of the sleeve drawn over it (less than 0: skin on the sleeve)`);
}
// While a hand is held up (the upper arm above level), its palm is to the viewer.
{
  const raised = states.flatMap((state) => state.arms.map((arm, i) => [arm, state.hands[i]])).filter(([arm]) => arm[0] > 1.7);
  if (raised.length > 0) console.log(`2d: with the upper arm above 1.7, the palm faces the viewer by at least ${Math.min(...raised.map(([, hand]) => hand.palm[2])).toFixed(2)} (1 is straight at the viewer)`);
}

for (const sample of samples) {
  fs.mkdirSync(`${out}/${sample}`, { recursive: true });
  const page = await open(`/compare/vrm.html?m=${sample}&${query}`);
  await page.evaluate((state) => { window.setArms(state.arms[0], state.arms[1]); window.settle(120); }, states[0]);
  const apart = { elbow: [], tip: [], palm: [], thumb: [] };
  for (const [n, state] of states.entries()) {
    const { picture, marks, hands } = await page.evaluate(([state, frame]) => {
      window.setArms(state.arms[0], state.arms[1]);
      window.settle(2, frame / 2);
      window.setView(...state.view);
      return { picture: window.shot(), marks: window.marks(), hands: window.hands() };
    }, [state, 1 / fps]);
    save(`${out}/${sample}/${numbered(n)}`, picture);
    for (const i of [0, 1]) {
      for (const joint of ["elbow", "tip"]) apart[joint].push(Math.hypot(state.marks[i][joint][0] - marks[i][joint][0], state.marks[i][joint][1] - marks[i][joint][1]));
      // the angle between the ways the palm and the thumb face on the two, in degrees (the sample gives them as [out, down, toward the viewer])
      for (const part of state.hands[i].kept ? [] : ["palm", "thumb"]) {
        const [a, b] = [state.hands[i][part], hands[i][part]];
        apart[part].push((Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] - a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI);
      }
    }
  }
  await page.close();
  // (two values a frame, one for each arm)
  const told = (values) => `mean ${(values.reduce((a, b) => a + b, 0) / values.length).toFixed(3)}, most ${Math.max(...values).toFixed(3)} at ${(Math.floor(values.indexOf(Math.max(...values)) / 2) / fps).toFixed(2)} s`;
  console.log(`${sample}: elbow ${told(apart.elbow)}; fingertips ${told(apart.tip)} (parts of the length of the arm)`);
  console.log(`${sample}: palm ${told(apart.palm)}; thumb ${told(apart.thumb)} (degrees between the ways they face, but for the frames where the forearm is drawn shorter to keep the hand in the view)`);
}
await browser.close();
server.close();
