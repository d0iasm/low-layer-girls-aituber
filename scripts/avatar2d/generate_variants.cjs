// Draws the pictures the parts of the 2D avatar are cut from, with the Gemini image model.
// Usage: node --env-file=.env scripts/avatar2d/generate_variants.cjs <folder with original.jpg> [names]
// original.jpg is the front view of the character in a T-pose (cut from the three-view sheet).
// draft.jpg is the same picture redrawn at 4K, and base.jpg is the draft with the colour of the
// eyes corrected; every other picture (stand.jpg, the figure standing at ease, among them) is an
// edit of base.jpg (or of nohead.jpg) that changes one
// thing and leaves the rest in place, so that build_assets.py can cut the parts by comparing
// them. Names that are left out are all drawn, in the order they depend on each other. Look at
// each result before building: the model sometimes moves the figure, and then that picture has to
// be drawn again.
const fs = require("fs");
const folder = process.argv[2];
const key = process.env.GEMINI_API_KEY;
if (!folder || !key) {
  console.error("usage: node --env-file=.env scripts/avatar2d/generate_variants.cjs <folder> [names]");
  process.exit(1);
}
// name: [picture it is drawn from, prompt]
const VARIANTS = {
  "draft": [
    "original",
    "Redraw this exact anime character illustration at much higher resolution, as the master front view for a rigged 2D puppet. It must be the same picture: same character, same T-pose, same proportions and position of every feature, same flat cel shading, same line art style and plain light-gray background, with nothing moved, added or removed. Make the lines crisp and clean and the flat colors smooth, as if drawn at this size. One correction only: her eyes are a clear light sky blue (not gray), with the same shape. The hoodie is sky blue, the hair navy, the shorts navy, the tights black. The whole figure, including both hands and the shoes, stays entirely inside the picture."
  ],
  "base": [
    "draft",
    "Edit this anime character illustration. Keep the character, pose, hair, hair clip, face shape, eyebrows, eyelashes, mouth, clothes, colors, line art, framing and background exactly the same, pixel for pixel. Change ONLY this: the irises of both eyes become a clear light sky blue (the same hue as her hoodie, a little deeper), with the same shape, size, pupils and highlights as now."
  ],
  "blink": [
    "base",
    "Edit this anime character illustration. Keep the character, pose, hair, clothes, colors, line art, framing and background exactly the same, pixel for pixel. Change ONLY the following on her face: both eyes are gently closed (simple downward-curved closed eyelid lines with lashes), as in a normal blink. The mouth stays the same small closed smile."
  ],
  "happy": [
    "base",
    "Edit this anime character illustration. Keep the character, pose, hair, clothes, colors, line art, framing and background exactly the same, pixel for pixel. Change ONLY the following on her face: both eyes are closed in a happy smiling shape (upward-arched closed eyes like ^ ^). The mouth stays the same small closed smile."
  ],
  "nohead": [
    "base",
    "Edit this anime character illustration. Keep the body, pose, hoodie, arms, hands, shorts, legs, colors, line art, framing and plain background exactly the same, pixel for pixel. Change ONLY this: remove her head completely (the face, all of the hair, the hair clip and the ears), as for a paper-doll body part sheet. Where the head and hair were, draw what was hidden behind them: the plain background, the complete neck in the same skin colour rising as a simple column and ending in a rounded top about where the chin was, and the complete hood, collar and shoulders of the hoodie with their line art, including the parts the hair used to cover. Do not move or resize anything."
  ],
  "bald": [
    "base",
    "Edit this anime character illustration. Keep the face (eyes, eyebrows, nose, mouth, face outline, skin colour), the neck, the hoodie, hood, arms, hands, shorts, legs, colors, line art, framing and plain background exactly the same, pixel for pixel. Change ONLY this: remove all of her hair and the hair clip, as for a paper-doll parts sheet, leaving a clean bald head. Where the hair was, draw what it was hiding: the complete smooth rounded top and sides of the head in the same skin colour with a clean outline, the forehead, both ears, the sides of the neck, the complete hood and shoulders of the hoodie with their line art, and the plain background. Do not move or resize anything."
  ],
  "stand": [
    "base",
    "Edit this anime character illustration (a T-pose front view for a rigged 2D puppet). Keep the head, face, hair, hair clip, neck, hood, drawstrings, chip emblem, the torso of the hoodie, the hem, shorts, legs, shoes, colors, flat cel shading, line art style, line weight, framing and plain background exactly the same, pixel for pixel, and do not move or resize the body. Change ONLY the arms: instead of the T-pose, both arms now hang down naturally and relaxed at her sides, symmetrically, as a person standing at ease. The upper arms come down from the shoulders close to the torso, the elbows are very slightly bent, and the relaxed hands hang beside the upper thighs at about the level of the shorts, with the backs of the hands toward the outside and the fingers together and loosely curled. Draw the shoulders of the oversized sky-blue hoodie naturally for this pose: soft dropped shoulders sloping down from the hood into the sleeves in one smooth outline, with a few natural folds, no sharp corners and no puffed-up shoulder. The loose sleeves hang with natural folds and end in the ribbed cuffs at the wrists. Leave a thin visible gap of background between each sleeve and the side of the torso from the elbow down. Where the outstretched arms were, draw the plain background. Both arms and hands are entirely inside the picture."
  ],
  "noarms": [
    "nohead",
    "Edit this illustration of a headless anime character body (a paper-doll parts sheet). Keep the neck, hood, drawstrings, chip emblem, torso of the hoodie, hem, shorts, legs, shoes, colors, line art, framing and plain background exactly the same, pixel for pixel. Change ONLY this: remove both arms completely (both sleeves, cuffs and hands), cut off at the shoulder seams. Where the arms were, draw what they were hiding: the plain background, and the complete sides of the hoodie torso from the rounded shoulders down to the hem, with a clean continuous outline in the same line art. The shoulders end in smooth rounded caps in the same sky-blue. Do not move or resize anything."
  ],
  "legs": [
    "nohead",
    "Edit this illustration of a headless anime character body (a paper-doll parts sheet). Keep the legs in black tights, the shoes, their position, colors, line art, framing and plain background exactly the same, pixel for pixel. Change ONLY this: remove everything above the legs (the hoodie, neck, arms, hands and the shorts). Where they were, draw the plain background, and draw the complete upper part of both legs that the shorts were hiding: the thighs continue upward in the same black tights and join at the hips as a simple pair of tights ending in a straight waistline. Do not move or resize anything."
  ]
};

async function draw(name) {
  const [from, text] = VARIANTS[name];
  const image = { inlineData: { mimeType: "image/jpeg", data: fs.readFileSync(`${folder}/${from}.jpg`).toString("base64") } };
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3-pro-image:generateContent", {
    method: "POST",
    headers: { "x-goog-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [image, { text }] }],
      generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "1:1", imageSize: "4K" } },
    }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(`${name}: ${response.status} ${JSON.stringify(body).replaceAll(key, "***").slice(0, 300)}`);
  const part = (body.candidates?.[0]?.content?.parts ?? []).find((candidate) => candidate.inlineData);
  if (!part) throw new Error(`${name}: no image in the answer`);
  fs.writeFileSync(`${folder}/${name}.jpg`, Buffer.from(part.inlineData.data, "base64"));
  console.log(name, "ok");
}

(async () => {
  const wanted = (process.argv[3] ?? Object.keys(VARIANTS).join(",")).split(",");
  // each stage is drawn from the pictures of the one before
  for (const stage of [["draft"], ["base"], ["blink", "happy", "nohead", "bald", "stand"], ["noarms", "legs"]]) {
    await Promise.all(stage.filter((name) => wanted.includes(name)).map(draw));
  }
})().catch((error) => {
  console.error(String(error.message ?? error));
  process.exit(1);
});
