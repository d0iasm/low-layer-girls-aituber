// The 2D avatar of the debug view: an illustration cut into parts that turn on joints, the way a
// skeleton does (in the manner of Live2D). It takes the same pose that drives the VRM model.
//
// The parts in avatar2d/ are cut from a front view in a T-pose by scripts/avatar2d/build_assets.py.
// Each is its own picture with what the parts in front of it hide drawn in: legs.png (the legs and
// shoes), body.png (the hoodie without sleeves, the shorts and the neck), armr.png and arml.png
// (the sleeves and hands, held out), armrd.png and armld.png (the same arms as they hang, from a
// drawing of the figure standing at ease), face.png (the head without hair) and hair.png. blink.png and
// happy.png replace the eyes, and nomouth.png covers the drawn mouth with skin. meta.json says
// where each picture goes and where the joints are. The mouth itself is drawn here, as one shape
// that opens the way a jaw does: the upper lip stays where it is and the lower lip goes down with
// the chin.
//
// Bones do not bend: the head and the neck keep their shape and only turn, the neck on its base
// and the head on the top of the neck; an arm turns at the shoulder, the elbow and the wrist.
// A part that hangs from another goes where that one goes.

const PARTS = ["legs", "body", "armrd", "armld", "armr", "arml", "face", "hair", "blink", "happy", "nomouth"];
// from back to front
const LAYERS = ["legs", "body", "armrd", "armld", "armr", "arml", "face", "hair"];
// The size of a cell of the mesh of each part, in the units of meta.json.
const CELL = { legs: 16, body: 4, armrd: 4, armld: 4, armr: 4, arml: 4, face: 4, hair: 4 };
// An arm has two drawings: `down`, as it hangs when the figure stands at ease, and `out`, held
// out to the side. Both are turned to the same joints, so they lie on each other. The hanging one
// is shown while the arm hangs, and the held-out one once the upper arm is raised or the elbow
// bends; between these headings of the upper arm one changes into the other.
// The hand of an arm that is not hanging is a part of its own, drawn from the side it is seen
// from: the palm, the back, the side of the thumb and the edge of the little finger (see
// scripts/avatar2d/hand_parts.mjs, which makes the pictures). All are of the avatar's own right
// hand with the fingers up. `size`: the canvas of a picture in the units of meta.json; `wrist`:
// where the wrist is on it; `half`: between which parts of its
// full width the half-open hand gives way to the open one; `flat`: between which parts of its full width the hand is seen as
// the picture from the side and as the flat one made narrower (the two are as wide as each
// other there); `larger`: how much larger the hand is than in the held-out drawing of the arm
// (against the forearm, the hands of the sample avatars are 0.46 to 0.59, and that one 0.47);
// `thin`: how wide the pictures from the side are, in parts of the width of the flat ones, which
// are not made narrower than that (the one from the side of the thumb is the relaxed hand of
// the standing drawing, with its fingers curled toward the palm, and so the wider); `quick`: how fast the hand turns to the way it should face
// (a wrist does not turn over within a frame or two); the hand is made larger from its
// fingertips, so that its wrist is nearer the cuff, as on the sample avatars. `inside`: how far short of where the
// sleeve is drawn again the picture of the hand ends, so that none of its forearm is seen on
// the sleeve; `base`: the row of the picture from the side of the
// thumb where the hand leaves the cuff, and `out`: how far past the end of the cuff that row is;
// `under`: how far before where the cuff begins the sleeve is drawn again over
// the hand, so that the hand comes out of the cuff.
const HAND = { pictures: ["palm", "back", "side", "edge", "halfpalm", "halfback"], size: [72, 104], wrist: [36, 70], larger: 1.22, thin: { side: 0.8, edge: 0.4 }, flat: [0.28, 0.4], half: [0.52, 0.65], under: 4, quick: 6, inside: 10, tuck: 8, base: 90, out: 5 };
const ARM_DRAWINGS = [["armrd", "down", 0], ["armld", "down", 1], ["armr", "out", 0], ["arml", "out", 1]];
const ARM_CHANGE = [0.01, 0.6];
// Between which parts of the half width of the sleeve at the elbow, from its middle, the cloth in
// the crook of an elbow that is not yet creased is kept: the line along its edge.
const CROOK_LINE = [0.7, 0.9];
// At which part of that change the held-out drawing takes the place of the hanging one.
const ARM_SWAP = 0.3;
// The line along the side of the hanging sleeve that is toward the body, which the illustration
// does not have: its width and how far below the shoulder it begins, in units, its colour, and
// by what part of that change it is there in full, or (`up`, `bend`) between which angles of the
// upper arm from how it hangs, and of the elbow from how it is bent there. `strip`: how far below the elbow the drawing
// has a line of its own on that side, and how far in from the end of the picture it may be.
const SIDE_LINE = { wide: 0.75, below: 24, colour: [52, 36, 96], by: 0.003, up: [0.01, 0.02], bend: [0.07, 0.14], gap: 8, taper: 14, strip: [34, 12] };
// and between these bends of the elbow, measured from how the arm hangs
const BEND_CHANGE = [0.25, 0.9];
// Where the edges of the arm are measured while it changes: steps along the arm, in the units of
// meta.json, from behind the shoulder to past the fingers.
const EDGE_FROM = -80;
const EDGE_STEP = 4;
const EDGE_STEPS = 130;
// how far from the side of the view the fingertips stay while they gesture
const HAND_MARGIN = 50;
// What each vowel does to the mouth, in the order of the pose's vowels (aa ih ou ee oh):
// how far the jaw drops (1 = the widest this face opens), the width of the mouth against the
// closed mouth, and how round the lips are.
const VOWEL_SHAPES = [
  { jaw: 0.85, width: 1.0, round: 0.25 },
  { jaw: 0.24, width: 1.1, round: 0.0 },
  { jaw: 0.22, width: 0.66, round: 0.9 },
  { jaw: 0.5, width: 1.05, round: 0.1 },
  { jaw: 0.62, width: 0.76, round: 1.0 },
];
// Ordinary talk opens the mouth a good deal less than its limit.
const TALK_OPENING = 0.8;
// The widest opening, as lip-to-lip distance against the width of the closed mouth. A relaxed
// human jaw in conversation opens about a third of the mouth's width.
const MAX_OPENING = 0.5;
// The mouth follows its target like a damped spring, so it cannot jump between shapes: a full
// change takes about a tenth of a second, as jaws and lips do.
const MOUTH_STIFFNESS = 34;
const LIP_LINE = "#7a5256";
const MOUTH_INSIDE = "#9c4450";
const TONGUE = "#e98e96";
// How far turning and nodding move the features across the face, against the half width of the
// head. The outline of the head stays.
const HEAD_DEPTH = 0.34;
// Limits of the head against the shoulders, in radians: a person who is standing and talking
// stays well inside the range of the neck.
const HEAD_LIMIT = { yaw: 0.2, pitch: 0.12, roll: 0.09 };
// The share of a tilt that the neck takes at its base; the head does the rest on top of it.
const NECK_SHARE = 0.4;
// The head follows the pose like a damped spring, so a turn takes about a third of a second.
const HEAD_STIFFNESS = 9;
// Which way a bone points, as the angle from straight down toward the outside of the body.
const heading = (a, b) => Math.atan2(a[0] - b[0], b[1] - a[1]);
// The five numbers of an arm are the headings of the upper arm and the forearm, the turn of the
// hand on the wrist, and how much of the length of the forearm and of the upper arm is seen (less
// than 1 when the bone points toward the viewer: the cosine of how far it leans forward). They
// give the two bones of the arm their directions in space, so the same numbers pose a rigged 3D
// figure (see scripts/avatar2d/compare/, where the sample avatars of avatar/samples/ are given the
// same poses and compared). An arm at rest is the arm of the standing drawing, as it is drawn.
// the most that the part of the forearm that is seen changes in a second
const SHORT_RATE = 9;
// The least of the forearm that is seen when it is drawn shorter to keep the hand inside the view:
// shorter than this, the lines of the sleeve are pressed together and are lost. (A hand that would
// still be outside the view is cut off by its side for the moment.)
const SHORT_LEAST = 0.42;
// How far inside the side of the view the fingertips are kept by that.
const VIEW_EDGE = 10;
// (on its way past level, for a few frames, a little shorter)
const SHORT_PASSING = 0.36;
// How fast the view goes out to each side for a raised hand, and back, in units a second.
const VIEW_RATE = [110, 40];
const ARM_REST = [0.28, 0, 0, 1, 1, 0];
// How far before the place where the hand leaves the sleeve the cuff begins, in the units of
// meta.json. From there on the sleeve and the hand keep their length when the forearm is seen
// shorter: the band of a cuff is a ring, and a ring is as wide from the front as from the side.
const CUFF_BAND = 30;
// The sleeve folds at the elbow from this far before the joint to this far past it. The upper arm
// keeps its shape down to the joint, and the fold is in the sleeve of the forearm: when the elbow
// bends far, the forearm lies over the upper arm with its own outline, and its sleeve goes round
// the joint.
const ELBOW_FOLD = [-4, 28];
// how far from the joint a sleeve that is bent far begins to narrow to the width of the joint
const ELBOW_TAPER = 44;
// How far to each side of the elbow the mesh of the held-out arm has closer columns, and how far
// apart those are.
const ELBOW_FINE = [70, 1];
// the half width of a sleeve that is bent far at the joint, against its half width as drawn
const ELBOW_WIDTH = 0.86;
// how far toward the joint the edge on the inside of the bend runs (1 = all the way)
const CROOK_DEPTH = 0.7;
// The corner of the elbow on the outside of the bend is cut off straight across at this distance
// from the joint, against the half width of the sleeve there.
const ELBOW_POINT = 1.18;
// how sharp the corners of the elbow are (larger = sharper)
const ELBOW_ROUND = 3;
// how much of the cloth above the joint of the shoulder is drawn in when the held-out arm hangs
const SHOULDER_DRAW = 0.25;
// (between these headings of the upper arm: none of it above the first, all of it below the second)
const SHOULDER_DROP = [1.45, 0.5];
// The sleeve is a tube whose width does not change with the heading of the arm (on the sample
// avatars the sleeve of the upper arm is as wide with the arm hanging as with it level: see
// scripts/avatar2d/compare/arm_widths.mjs). What changes is how much room there is beside the
// body: where the under side of the sleeve of a lowered arm would lie over the body, it is
// drawn in to the side of the body, and no farther. `wide`: how far under the line of the arm
// the sleeve of the held-out drawing reaches; `least`: the least part of it that is left where
// there is no room at all; `step`: how far apart along the arm the room is looked up;
// `headings`: above the first heading of the upper arm nothing is drawn in, below the second
// all of it; `straight`: the bends of the elbow between which the forearm stops taking part.
// `merge`: how far inside the side of the body the under side of the sleeve has gone unseen,
// `lower`: from how far under the line of the arm, and `near`: up to which parts of the
// length of the upper arm from the shoulder.
const ROOM = { wide: 32, least: 0.38, step: 4, headings: [1.45, 1.0], straight: [0.2, 0.5], merge: 14, lower: [2, 14], near: [0.5, 0.85], early: 0.2, over: 5, past: 30 };
// How far toward the body the end of a level or raised sleeve is taken, and where along the arm
// from the shoulder that ends.
const RISE_IN = 30;
const RISE_REACH = [10, 90];
// The headings of the upper arm between which that is done.
const RISE = [1.0, 1.15];
// The mark on the chest (on the viewer's right), with one cell of the mesh round it: how far from
// the middle of the body it is, how far below the joints of the shoulders, and over what distance
// round it the cloth goes from moving with the mark to moving as cloth (`inner`: on the side of
// the drawstring, which is close by and stays as it is). A printed mark keeps its shape: all of
// it moves as its middle does when a raised arm lifts the shoulder beside it.
const MARK = { side: [28, 61.5], below: [-2.5, 27.5], round: 6, inner: 2 };
// How much of its height above the joint the corner of the body's shoulder loses under such an
// arm, and how far from the middle of the body that corner begins.
const CORNER_DRAW = 0.9;
const CORNER_FROM = [62, 70];
// (the headings between which it loses it: only once the end of the sleeve has come in over it)
const CORNER_RISE = [1.15, 1.6];
// The cloth between a raised arm and the side of the body, as on the sample avatars, where the
// side runs from near the waist out to the lower edge of the sleeve (scripts/avatar2d/compare/
// sides.mjs measures it). `from`: the headings of the upper arm between which it comes; `waist`
// and `under`: how far below the shoulder joints the side stays where it is and where it meets
// the sleeve of a level arm; `side`, `inner` and `whole`: how far from the middle the side of the
// body is, where the body begins to be drawn out with it (outside the mark on the chest, which
// keeps its shape), and from where it is moved whole (so the line of the outline is not made
// wider); `above`: how far above `under` the body is still taken along, so that it lies behind
// the whole lower half of the sleeve; `fade` and `lower`: between which parts of `reach` along
// the arm, and how far below the line of the arm, the sleeve is let go unseen over that cloth; `sleeve`: how far the lower edge of
// the sleeve is from the line of the arm; `reach`: how far along the upper arm the side meets
// it, for a level arm and for a raised one; `curve`: above 1, the side turns outward more the
// nearer it is to the sleeve.
const WEB = { from: [0.5, 1.45], waist: 165, under: 36, side: 86, inner: 60, whole: 80, sleeve: 10, reach: [0.68, 0.88], curve: 1.15, above: 56, fade: [0.5, 1], lower: [0, 14] };
// A small gesture takes about a third of a second to form, like the head.
const ARM_STIFFNESS = 7;
// Raising a hand takes most of a second, so a large move goes on a softer spring; the forearm and
// the hand follow the upper arm a moment later.
const POSE_STIFFNESS = 4.6;
// Poses asked for by name.
const ARM_POSES = {
  up: { upper: 2.25, fore: 2.95, seconds: 10 },
  // waving: the forearm swings on the elbow, and the hand a little more on the wrist
  wave: { upper: 1.85, fore: 2.9, swing: 0.3, rate: 2.6, seconds: 4.5 },
};
// On the sample avatars, a hand that gestures is in front of the body or beside the shoulder: the
// upper arm leaves the side a little and leans forward, the elbow bends about a right angle, and
// the forearm comes up toward the viewer. A forearm that points out to the side from a hanging
// upper arm is not a gesture anyone makes.
// Which arms a pose moves; the first arm is the avatar's own right, on the left of the picture.
const POSES = {
  RIGHT_UP: ["up", null], LEFT_UP: [null, "up"], BOTH_UP: ["up", "up"],
  RIGHT_WAVE: ["wave", null], LEFT_WAVE: [null, "wave"], BOTH_WAVE: ["wave", "wave"],
  DOWN: ["down", "down"],
};
// Gestures that go with talking (see gesture.js for when each is made). The arm ones give the
// numbers of an arm at the height of the gesture (see ARM_REST) and how long it is held, in
// seconds; a forearm that comes toward the viewer is drawn shorter. The last number turns the
// forearm about itself, which the elbow does not decide: the palm of a hand held up beside the
// shoulder is turned to the viewer, that of a hand on the chest to the chest, and those of the
// open hands upward. `beat` marks a word with a small bounce.
const ARM_GESTURES = {
  // the hand comes up in front of the chest
  beat: { arm: [0.3, -2.6, 0, 0.7, 0.93, 0], hold: 0.9, bounce: 0.1 },
  // both hands apart in front, the forearms out and toward the viewer: this much, all of it
  open: { arm: [0.32, 1.86, 0.1, 0.6, 0.95, 1.2], hold: 1.3, both: true },
  // a hand held up beside the shoulder: one, first, look
  count: { arm: [0.45, 2.98, 0, 0.91, 0.95, -0.8], hold: 1.2, bounce: 0.06 },
  // a hand on the chest: I, me
  chest: { arm: [0.5, -2.11, -0.1, 0.87, 0.9, 0.8], hold: 1.2 },
  // a small wave beside the shoulder
  // (the hand goes up whatever the size, which only changes the swing)
  wave: { arm: [0.5, 3.0, 0, 0.94, 0.95, -0.8], hold: 1.5, swing: 0.24, rate: 2.9, whole: true },
};
// Gestures of the head, as the most it turns (radians) and how long the gesture lasts.
const HEAD_GESTURES = {
  nod: { axis: 1, amount: 0.1, seconds: 0.7 },
  tilt: { axis: 2, amount: 0.065, seconds: 1.5 },
  shake: { axis: 0, amount: 0.12, seconds: 0.9 },
};
// How fast the corners of the mouth move between the smile and the neutral line.
const SMILE_STIFFNESS = 10;
// What a view shows at least, in the units of meta.json: from just above the hair to the waist.
const VIEW = { width: 460, top: 32 };

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`${url} を読み込めません。`));
    image.src = url;
  });
}

// How much of the turn of the hand comes from the hinge of the elbow, by the sine of its bend:
// below the first the elbow is as good as straight and its hinge has no direction of its own.
const HINGE_FROM = [0.3, 0.6];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit3 = (a) => { const long = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / long, a[1] / long, a[2] / long]; };
// (the part of a that is square to the unit vector b)
const square = (a, b) => { const along = dot(a, b); return unit3([a[0] - b[0] * along, a[1] - b[1] * along, a[2] - b[2] * along]); };
/**
 * How an arm is turned in space, from its numbers: the headings of the upper arm and the forearm,
 * (the turn of the hand in the picture, not used here,) how much of the forearm and of the upper
 * arm is seen, and how far the forearm is turned about itself (radians; + is supination, which
 * turns the palm of a forearm held out in front upward, - is pronation). The vectors are [toward the outside of that
 * arm, up, toward the viewer], the same for both arms.
 *
 * The elbow is a hinge, and in the T-pose (palms down) it bends toward the viewer. So the axis
 * of the hinge is square to the upper arm and the forearm, the palm faces along it, and the
 * upper arm is turned about itself as far as that takes. An arm that is nearly straight has no
 * such axis: it takes the one of an arm raised sideways without a turn (palm down when level,
 * toward the body when it hangs), and the two are mixed by the bend of the elbow (HINGE_FROM).
 * The sample avatars of scripts/avatar2d/compare/ are posed by the same rule.
 */
export const armTurn = ([upper, fore, , foreSeen = 1, upperSeen = 1, supination = 0]) => {
  const us = Math.min(1, Math.max(0.05, upperSeen));
  const fs = Math.min(1, Math.max(0.05, foreSeen));
  const u = [Math.sin(upper) * us, -Math.cos(upper) * us, Math.sqrt(1 - us * us)];
  const f = [Math.sin(fore) * fs, -Math.cos(fore) * fs, Math.sqrt(1 - fs * fs)];
  const plain = square([-Math.cos(upper), -Math.sin(upper), 0], u);
  const bent = cross(u, f);
  const bend = Math.hypot(bent[0], bent[1], bent[2]);
  const much = smooth(HINGE_FROM[0], HINGE_FROM[1], bend);
  const hinge = square(bend > 1e-6 ? [plain[0] * (1 - much) + (bent[0] / bend) * much, plain[1] * (1 - much) + (bent[1] / bend) * much, plain[2] * (1 - much) + (bent[2] / bend) * much] : plain, u);
  // the hand: the palm faces along the hinge, the thumb is square to it and to the fingers
  const flat = square(hinge, f);
  const side = cross(flat, f);
  const cos = Math.cos(-supination);
  const sin = Math.sin(-supination);
  // (turned about the forearm: the two are square to it, so they only turn into each other)
  const palm = [flat[0] * cos - side[0] * sin, flat[1] * cos - side[1] * sin, flat[2] * cos - side[2] * sin];
  const thumb = [side[0] * cos + flat[0] * sin, side[1] * cos + flat[1] * sin, side[2] * cos + flat[2] * sin];
  return { upper: u, fore: f, hinge, palm, thumb };
};

export class Avatar2DView {
  /** @param {HTMLCanvasElement} canvas @param {string} assets URL of the folder with the parts */
  constructor(canvas, assets = "avatar2d/") {
    this.canvas = canvas;
    this.assets = assets;
    this.ready = false;
    this.width = 0;
    this.height = 0;
    // yaw, pitch and roll of the head, each with its speed
    this.head = { angles: [0, 0, 0], speeds: [0, 0, 0] };
    // Each arm: its five numbers (see ARM_REST) with their speeds, the pose being held and the
    // gesture being made.
    this.arms = [0, 1].map(() => ({
      phase: Math.random() * 6.28, angles: [...ARM_REST], speeds: [0, 0, 0, 0, 0, 0],
      pose: null, poseUntil: 0, poseSince: 0, gesture: null,
    }));
    this.headGesture = null;
    this.clock = 0;
    this.hair = 0;
    this.hairSpeed = 0;
    this.faceKey = "";
    // jaw, width and roundness of the mouth, each with its speed
    this.mouth = { jaw: 0, width: 1, round: 0, speeds: [0, 0, 0], smile: 1, smileSpeed: 0 };
    // (WebGL 2 where there is one: it can give pictures of any size the smaller copies that keep
    // a thin drawn line whole when a part is shown small or a sleeve is seen shorter)
    const options = { alpha: true, premultipliedAlpha: true, antialias: true };
    const second = canvas.getContext("webgl2", options);
    const gl = second ?? canvas.getContext("webgl", options);
    this.smaller = Boolean(second);
    if (!gl) throw new Error("WebGL を使えません。");
    this.gl = gl;
  }

  async load() {
    const meta = await (await fetch(`${this.assets}meta.json`, { cache: "no-store" })).json();
    const images = await Promise.all(PARTS.map((name) => loadImage(`${this.assets}${name}.png`)));
    this.meta = meta;
    this.rig = meta.rig;
    this.images = Object.fromEntries(PARTS.map((name, i) => [name, images[i]]));
    const hands = await Promise.all(HAND.pictures.map((name) => loadImage(`${this.assets}hand${name}.png`)));
    this.handImages = Object.fromEntries(HAND.pictures.map((name, i) => [name, hands[i]]));
    // pixels of the pictures per unit of meta.json
    this.scale = meta.scale;
    // sizes that were tuned on a head 236 units wide are given against the head of this figure
    this.unit = this.rig.face.rx / 118;
    const skin = (arm) => ({
      ...arm,
      upper: heading(arm.shoulder, arm.elbow),
      fore: heading(arm.elbow, arm.wrist),
      upperLength: Math.hypot(arm.elbow[0] - arm.shoulder[0], arm.elbow[1] - arm.shoulder[1]),
      foreLength: Math.hypot(arm.tip[0] - arm.elbow[0], arm.tip[1] - arm.elbow[1]),
      wristLength: Math.hypot(arm.wrist[0] - arm.elbow[0], arm.wrist[1] - arm.elbow[1]),
    });
    this.skins = { out: skin(this.rig.arm), down: skin(this.rig.armDown) };
    this.skin = this.skins.down;
    // at rest the arms are exactly as the standing drawing has them
    ARM_REST[0] = this.skins.down.upper;
    ARM_REST[1] = this.skins.down.fore;
    for (const arm of this.arms) arm.angles = [...ARM_REST];
    this.face = document.createElement("canvas");
    this.face.width = this.images.face.naturalWidth;
    this.face.height = this.images.face.naturalHeight;
    this.faceContext = this.face.getContext("2d");
    this.createMesh();
    this.ready = true;
  }

  createMesh() {
    const gl = this.gl;
    const compile = (type, source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    };
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER,
      "attribute vec2 p;attribute vec2 t;attribute float o;varying vec2 v;varying float w;void main(){v=t;w=o;gl_Position=vec4(p,0.,1.);}"));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER,
      "precision mediump float;varying vec2 v;varying float w;uniform sampler2D s;uniform float a;void main(){gl_FragColor=texture2D(s,v,-1.0)*a*w;}"));
    gl.linkProgram(program);
    gl.useProgram(program);
    // (o is how much of a vertex is seen: 1 everywhere but where a part gives its own values)
    this.attributes = { p: gl.getAttribLocation(program, "p"), t: gl.getAttribLocation(program, "t"), o: gl.getAttribLocation(program, "o") };
    this.opacity = gl.getUniformLocation(program, "a");
    gl.enableVertexAttribArray(this.attributes.p);
    gl.enableVertexAttribArray(this.attributes.t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

    // Each part has a mesh over its own box and its own picture.
    this.layers = {};
    this.positions = {};
    for (const name of LAYERS) {
      const box = this.meta.parts[name];
      // The columns of the mesh are evenly spaced, but for the held-out drawings of the arms:
      // there the columns round the elbow are closer, because the whole turn of the elbow is
      // made within a short length of the sleeve, and with few columns across it the outline of
      // the bent elbow would be seen as a few straight pieces.
      const columns = [];
      const held = ARM_DRAWINGS.find((entry) => entry[0] === name && entry[1] === "out");
      const elbowAt = held ? (held[2] === 1 ? 2 * this.rig.center - this.skins.out.elbow[0] : this.skins.out.elbow[0]) : null;
      for (let x = 0; x < box.w;) {
        columns.push(x / box.w);
        x += held && Math.abs(box.x + x - elbowAt) < ELBOW_FINE[0] ? ELBOW_FINE[1] : CELL[name];
      }
      columns.push(1);
      const nx = columns.length - 1;
      const ny = Math.max(2, Math.ceil(box.h / CELL[name]));
      const count = (nx + 1) * (ny + 1);
      const rest = new Float32Array(count * 2);
      const uv = new Float32Array(count * 2);
      const indices = [];
      for (let j = 0; j <= ny; j++) {
        for (let i = 0; i <= nx; i++) {
          const k = j * (nx + 1) + i;
          rest[2 * k] = box.x + box.w * columns[i];
          rest[2 * k + 1] = box.y + (box.h * j) / ny;
          uv[2 * k] = columns[i];
          uv[2 * k + 1] = j / ny;
          if (i < nx && j < ny) indices.push(k, k + 1, k + nx + 1, k + 1, k + nx + 2, k + nx + 1);
        }
      }
      const buffer = (target, data, usage) => {
        const made = gl.createBuffer();
        gl.bindBuffer(target, made);
        gl.bufferData(target, data, usage);
        return made;
      };
      const positions = new Float32Array(count * 2);
      // (the held-out drawings of the arms are used without their hands: see HAND)
      // (no smaller copies for the face, whose picture is painted again as the mouth and the eyes move)
      const texture = this.texture(held ? this.withoutHand(name, "out", held[2]) : this.images[name], name !== "face");
      this.positions[name] = positions;
      // (a hanging drawing of an arm has its hand until the other hand has taken its place)
      const hanging = ARM_DRAWINGS.find((entry) => entry[0] === name && entry[1] === "down");
      this.layers[name] = {
        rest, positions, texture, count: indices.length, indices,
        textures: hanging ? { whole: texture, bare: this.texture(this.withoutHand(name, "down", hanging[2]), true), lined: this.texture(this.withoutHand(name, "down", hanging[2], true), true), away: this.texture(this.withoutHand(name, "down", hanging[2], false, true), true) } : null,
        uvBuffer: buffer(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW),
        positionBuffer: buffer(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW),
        indexBuffer: buffer(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW),
      };
    }
    // The hands: for each arm, a picture from the side under a flat one (see HAND).
    const pictures = Object.fromEntries(HAND.pictures.map((name) => [name, this.texture(this.handImages[name], true)]));
    // (three rows of two points: the fingertips, the joint of the wrist, and the end of the forearm)
    const corners = new Float32Array([0, 0, 1, 0, 0, 0.5, 1, 0.5, 0, 1, 1, 1]);
    const quad = () => {
      const made = { positions: new Float32Array(12), count: 12, opacity: 0, texture: pictures.palm };
      for (const [key, target, data, usage] of [["uvBuffer", gl.ARRAY_BUFFER, corners, gl.DYNAMIC_DRAW], ["positionBuffer", gl.ARRAY_BUFFER, made.positions, gl.DYNAMIC_DRAW], ["indexBuffer", gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4]), gl.STATIC_DRAW]]) {
        made[key] = gl.createBuffer();
        gl.bindBuffer(target, made[key]);
        gl.bufferData(target, data, usage);
      }
      return made;
    };
    this.hands = [0, 1].map(() => ({ pictures, thin: quad(), flat: quad() }));
    this.weighArms();
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
  }

  /** A texture of a picture, with smaller copies of it if the view is smaller than the pictures. */
  texture(picture, copies) {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    if (this.smaller && copies) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    }
    return texture;
  }

  /**
   * A drawing of an arm with nothing past the end of its cuff: the hand is a part of its own (see
   * HAND). Past where the cuff begins, only the cloth is kept, and the line round it: what has
   * cloth just before it along the forearm.
   */
  withoutHand(name, kind, side, lined = false, hand = false) {
    const picture = this.images[name];
    const box = this.meta.parts[name];
    const arm = kind === "out" ? this.rig.arm : this.rig.armDown;
    const canvas = document.createElement("canvas");
    const width = (canvas.width = picture.naturalWidth);
    const height = (canvas.height = picture.naturalHeight);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(picture, 0, 0);
    const perUnit = width / box.w;
    // the elbow and the wrist in the pixels of the picture
    const at = (point) => [((side === 1 ? 2 * this.rig.center - point[0] : point[0]) - box.x) * perUnit, (point[1] - box.y) * perUnit];
    const elbow = at(arm.elbow);
    const wrist = at(arm.wrist);
    const long = Math.hypot(wrist[0] - elbow[0], wrist[1] - elbow[1]);
    const axis = [(wrist[0] - elbow[0]) / long, (wrist[1] - elbow[1]) / long];
    const found = context.getImageData(0, 0, width, height);
    const { data } = found;
    const cloth = (x, y) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return false;
      const k = (y * width + x) * 4;
      return data[k + 3] >= 128 && data[k + 2] > data[k] + 12 && data[k] + data[k + 1] + data[k + 2] > 450;
    };
    const line = 1.75 * perUnit;
    // (from the side of the picture that is toward the body, inward)
    const step = side === 1 ? 1 : -1;
    const dark = (x, y) => { const k = (y * width + x) * 4; return data[k + 3] > 127 && data[k] + data[k + 1] + data[k + 2] < 400; };
    const gone = [];
    for (let y = 0; y < height && !hand; y++) {
      for (let x = 0; x < width; x++) {
        const far = (x - elbow[0]) * axis[0] + (y - elbow[1]) * axis[1];
        if (far < long * 0.6) continue;
        // (nothing of the sleeve is further than a little past the wrist: the shade between the fingers has the colour of the cloth)
        const sleeve = far < long + 16 * perUnit;
        if (sleeve && (cloth(x, y) || cloth(Math.round(x - axis[0] * line), Math.round(y - axis[1] * line)) || cloth(Math.round(x - axis[0] * line * 0.5), Math.round(y - axis[1] * line * 0.5)))) continue;
        // (the lines along the two sides of the forearm and the cuff run along the arm: they have cloth beside them)
        if (sleeve && dark(x, y) && (cloth(Math.round(x - axis[1] * line), Math.round(y + axis[0] * line)) || cloth(Math.round(x + axis[1] * line), Math.round(y - axis[0] * line)))) continue;
        gone.push((y * width + x) * 4);
      }
    }
    for (const k of gone) data[k] = data[k + 1] = data[k + 2] = data[k + 3] = 0;
    // The hanging drawing has no line along the side of its sleeve that is toward the body: in
    // the illustration the sleeve goes over into the body there. An arm that leaves the side is
    // given that line (see SIDE_LINE), from below the armpit down, wherever the picture ends in cloth.
    // (Along the forearm the drawing has its line, with a strip of the body beyond it, which was
    // cut out with the arm: that strip is taken away with the hand, or it would go with the arm.)
    if (kind === "down") {
      const first = Math.round(elbow[1] + SIDE_LINE.strip[0] * perUnit);
      const ends = [];
      const strips = [];
      for (let y = first; y < Math.min(height, wrist[1]); y++) {
        let end = -1;
        for (let x = side === 1 ? 0 : width - 1; x >= 0 && x < width; x += step) if (data[(y * width + x) * 4 + 3] > 0) { end = x; break; }
        let strip = 0;
        for (let n = 1; end >= 0 && n <= SIDE_LINE.strip[1] * perUnit; n++) {
          const x = end + n * step;
          if (x < 0 || x >= width) break;
          if (!dark(x, y)) continue;
          // (the soft outer side of the line is left with it, so the line keeps its width)
          strip = n;
          for (let back = 1; back <= 2 && strip > 1; back++) {
            const k = (y * width + end + (n - back) * step) * 4;
            if (data[k] + data[k + 1] + data[k + 2] < 540) strip = n - back;
            else break;
          }
          break;
        }
        ends.push(end);
        strips.push(strip);
      }
      // (as wide as in the rows about each row, so a row where the line is faint is not left)
      for (let row = 0; row < ends.length; row++) {
        const near = strips.slice(Math.max(0, row - 5), row + 6).sort((one, two) => one - two);
        const strip = Math.max(strips[row], near[near.length >> 1]);
        for (let back = 0; back < strip; back++) data[((first + row) * width + ends[row] + back * step) * 4 + 3] = 0;
      }
    }
    if (lined) {
      // (this picture is of that line alone, drawn over the sleeve)
      const kept = new Uint8Array(width * height);
      const wide = Math.round(SIDE_LINE.wide * perUnit);
      const from = Math.round((arm.shoulder[1] - box.y + SIDE_LINE.below) * perUnit);
      const ends = [];
      const plain = [];
      for (let y = from; y < height; y++) {
        let end = -1;
        for (let x = side === 1 ? 0 : width - 1; x >= 0 && x < width; x += step) if (data[(y * width + x) * 4 + 3] > 127) { end = x; break; }
        let cloths = end >= 0;
        for (let n = 1; cloths && n <= wide + 2; n++) if (!cloth(end + n * step, y)) cloths = false;
        ends.push(end);
        plain.push(cloths);
      }
      for (let row = 0; row < ends.length; row++) {
        // (a row between rows that have the line has it too, so the line is whole; and it is
        // as dark at the soft end of the picture as inside it)
        const between = plain.slice(Math.max(0, row - SIDE_LINE.gap), row).includes(true) && plain.slice(row + 1, row + 1 + SIDE_LINE.gap).includes(true);
        if (ends[row] < 0 || !(plain[row] || between)) continue;
        for (let n = 0; n <= wide; n++) {
          const k = ((from + row) * width + ends[row] + n * step) * 4;
          // (it begins thin below the armpit, as a drawn line does)
          const much = (n === wide ? 0.5 : 1) * Math.min(1, (row + 1) / (SIDE_LINE.taper * perUnit));
          for (let c = 0; c < 3; c++) data[k + c] = Math.round(data[k + c] + (SIDE_LINE.colour[c] - data[k + c]) * much);
          data[k + 3] = 255;
          kept[k >> 2] = 1;
        }
      }
      for (let k = 0; k < kept.length; k++) if (!kept[k]) data[4 * k] = data[4 * k + 1] = data[4 * k + 2] = data[4 * k + 3] = 0;
    }
    context.putImageData(found, 0, 0);
    return canvas;
  }

  /**
   * For each vertex of each drawing of an arm: how much it goes with the upper arm, and how much
   * it is past the elbow and past the wrist. Both arms are measured as the arm on the left of the
   * picture.
   */
  weighArms() {
    const center = this.rig.center;
    const unit = (a, b) => {
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    };
    for (const skin of Object.values(this.skins)) {
      skin.upperAxis = unit(skin.shoulder, skin.elbow);
      skin.foreAxis = unit(skin.elbow, skin.wrist);
    }
    for (const [name, kind, side] of ARM_DRAWINGS) {
      const skin = this.skins[kind];
      const layer = this.layers[name];
      const upper = skin.upperAxis;
      const fore = skin.foreAxis;
      // across the elbow, the fold runs along the line that halves the angle of the joint
      const bend = unit([0, 0], [upper[0] + fore[0], upper[1] + fore[1]]);
      skin.bendAxis = bend;
      const weigh = (rest, fold = ELBOW_FOLD) => {
        const count = rest.length / 2;
        const weights = { shoulderAlong: new Float32Array(count), shoulderAcross: new Float32Array(count), shoulder: new Float32Array(count), elbow: new Float32Array(count), elbowAlong: new Float32Array(count), foreAlong: new Float32Array(count), elbowAcross: new Float32Array(count), wrist: new Float32Array(count) };
        for (let k = 0; k < count; k++) {
          const x = side === 1 ? 2 * center - rest[2 * k] : rest[2 * k];
          const y = rest[2 * k + 1];
          const along = (x - skin.shoulder[0]) * upper[0] + (y - skin.shoulder[1]) * upper[1];
          // The cloth on the shoulder stays with the body, and the sleeve comes round to the arm
          // over a stretch below it: on the inside of the turn the cloth is pressed together, on
          // the outside it is drawn out, as a sleeve does.
          weights.shoulderAlong[k] = along;
          // (how far below the line of the upper arm, or above it when negative)
          weights.shoulderAcross[k] = (x - skin.shoulder[0]) * upper[1] - (y - skin.shoulder[1]) * upper[0];
          weights.shoulder[k] = kind === "down" ? smooth(-30, 40, along) : smooth(-16, 34, along);
          // The sleeve folds over a short stretch at the elbow, and the hand turns where it leaves
          // the cuff; the stretches between the joints keep their shape.
          weights.elbowAlong[k] = (x - skin.elbow[0]) * bend[0] + (y - skin.elbow[1]) * bend[1];
          weights.elbowAcross[k] = -(x - skin.elbow[0]) * bend[1] + (y - skin.elbow[1]) * bend[0];
          // (the turn is shared out evenly along the fold, so the cloth goes round the joint in
          // even steps)
          const through = Math.min(1, Math.max(0, (weights.elbowAlong[k] - fold[0]) / (fold[1] - fold[0])));
          weights.elbow[k] = through + (through * through * (3 - 2 * through) - through) * 0.35;
          weights.wrist[k] = smooth(-14, 6, (x - skin.wrist[0]) * fore[0] + (y - skin.wrist[1]) * fore[1]);
          weights.foreAlong[k] = (x - skin.elbow[0]) * fore[0] + (y - skin.elbow[1]) * fore[1];
        }
        return weights;
      };
      // The outline of the drawing, a point for each unit of meta.json along it. While one drawing
      // of the arm changes into the other, these say where the edge of each is (see deform).
      // (The hanging drawing is traced without the strip of the body beyond the line of its
      // forearm, which is not drawn once the arm leaves the side: its edge there is that line,
      // and it is that line which is taken to the edge of the held-out drawing.)
      // (what is measured from all that is drawn is measured from the drawing as it is)
      const { edge: whole, pixels } = this.trace(name);
      const edge = kind === "down" ? this.trace(name, this.withoutHand(name, "down", side, false, true)).edge : whole;
      layer.outline = { rest: edge, weights: weigh(whole) };
      // where the two edges of the sleeve are at the joint of the elbow, across the arm
      let low = Infinity;
      let high = -Infinity;
      // (of the drawing as it is)
      for (let k = 0; k < whole.length / 2; k++) {
        if (Math.abs(layer.outline.weights.elbowAlong[k]) > 6) continue;
        low = Math.min(low, layer.outline.weights.elbowAcross[k]);
        high = Math.max(high, layer.outline.weights.elbowAcross[k]);
      }
      layer.joint = low < high ? { middle: (low + high) / 2, half: (high - low) / 2 } : { middle: 0, half: skin.width / 2 };
      // a wider sleeve folds over a longer stretch
      layer.fold = [ELBOW_FOLD[0], Math.max(ELBOW_FOLD[1], layer.joint.half * 1.25)];
      layer.outline.weights = weigh(edge, layer.fold);
      layer.weights = weigh(layer.rest, layer.fold);
      // how much of each vertex is seen (see the crease of the elbow in deform)
      layer.seen = new Float32Array(layer.rest.length / 2).fill(1);
      layer.seenBuffer = this.gl.createBuffer();
      this.gl.bindBuffer(this.gl.ARRAY_BUFFER, layer.seenBuffer);
      this.gl.bufferData(this.gl.ARRAY_BUFFER, layer.seen, this.gl.DYNAMIC_DRAW);
      // The cells of the mesh are drawn in order from the shoulder to the hand, so that a forearm
      // or a hand that lies over the upper arm is seen in front of it.
      const cells = [];
      for (let at = 0; at < layer.indices.length; at += 6) cells.push(layer.indices.slice(at, at + 6));
      const far = (cell) => layer.weights.shoulderAlong[cell[0]] + layer.weights.elbowAlong[cell[0]];
      cells.sort((a, b) => far(a) - far(b));
      this.gl.bindBuffer(this.gl.ELEMENT_ARRAY_BUFFER, layer.indexBuffer);
      this.gl.bufferData(this.gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(cells.flat()), this.gl.STATIC_DRAW);
      layer.cells = cells;
      // How far from the elbow the hand comes out of the cuff: the first place along the forearm
      // where more of what is drawn is skin than cloth.
      const skinAt = new Float32Array(400);
      const clothAt = new Float32Array(400);
      for (let k = 0; k < pixels.length; k += 3) {
        const x = side === 1 ? 2 * center - pixels[k] : pixels[k];
        const from = Math.round((x - skin.elbow[0]) * fore[0] + (pixels[k + 1] - skin.elbow[1]) * fore[1]);
        if (from >= 0 && from < 400) (pixels[k + 2] ? skinAt : clothAt)[from]++;
      }
      let cuff = Math.round(skin.wristLength * 0.6);
      while (cuff < 399 && skinAt[cuff] <= clothAt[cuff]) cuff++;
      layer.cuff = cuff;
      // where the cuff begins, from the elbow
      layer.sleeve = Math.max(10, cuff - CUFF_BAND);
      if (side === 0) {
        skin.sleeve = layer.sleeve;
        skin.cuff = cuff;
      }
      // from which cell on the sleeve is drawn again over the hand (see HAND)
      layer.cuffFrom = 6 * Math.max(0, layer.cells.findIndex((cell) => layer.weights.foreAlong[cell[0]] >= layer.sleeve - HAND.under));
      // (and from the middle of the forearm, for the hanging drawing while it is the one seen)
      layer.foreFrom = 6 * Math.max(0, layer.cells.findIndex((cell) => layer.weights.foreAlong[cell[0]] >= layer.sleeve / 2));
      if (kind === "out") {
        // The hand of this arm: where its wrist and its fingertips are in the drawing, which are
        // moved as the drawing is.
        const mirrored = (point) => [side === 1 ? 2 * center - point[0] : point[0], point[1]];
        // (and the place on the forearm from which the sleeve is drawn again over the hand)
        const again = [skin.elbow[0] + fore[0] * (layer.sleeve - HAND.under), skin.elbow[1] + fore[1] * (layer.sleeve - HAND.under)];
        const ends = [skin.elbow[0] + fore[0] * layer.cuff, skin.elbow[1] + fore[1] * layer.cuff];
        const points = new Float32Array([...mirrored(skin.wrist), ...mirrored(skin.tip), ...mirrored(again), ...mirrored(ends)]);
        const length = Math.hypot(skin.tip[0] - skin.wrist[0], skin.tip[1] - skin.wrist[1]);
        layer.hand = { rest: points, weights: weigh(points, layer.fold), length };
      }
    }
  }

  /** The points on the edge of a part and all of its pixels, in the units of meta.json. */
  trace(name, picture = this.images[name]) {
    const box = this.meta.parts[name];
    const width = Math.round(box.w);
    const height = Math.round(box.h);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(picture, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    const solid = (x, y) => x >= 0 && y >= 0 && x < width && y < height && data[(y * width + x) * 4 + 3] >= 128;
    const points = [];
    // every pixel that is drawn: where it is, and whether it is skin (redder than it is blue)
    const pixels = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!solid(x, y)) continue;
        const at = (y * width + x) * 4;
        const px = box.x + ((x + 0.5) * box.w) / width;
        const py = box.y + ((y + 0.5) * box.h) / height;
        pixels.push(px, py, data[at] > data[at + 2] + 12 ? 1 : 0);
        if (solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1)) continue;
        points.push(px, py);
      }
    }
    return { edge: new Float32Array(points), pixels };
  }

  /**
   * Takes a pose by name (see POSES): an arm goes up or waves and comes down by itself after a
   * while, or at once with DOWN. Returns false for a name it does not know.
   */
  setPose(name) {
    const sides = POSES[name];
    if (!sides) return false;
    for (const [i, kind] of sides.entries()) {
      if (kind === null) continue;
      const arm = this.arms[i];
      arm.pose = kind === "down" ? null : kind;
      arm.gesture = null;
      arm.poseSince = this.clock;
      arm.poseUntil = kind === "down" ? 0 : this.clock + ARM_POSES[kind].seconds;
    }
    return true;
  }

  /**
   * Makes a gesture that goes with talking (see ARM_GESTURES and HEAD_GESTURES). `amount` (0 to 1)
   * is how large it is, `side` the arm (0 = the avatar's own right) or the direction of the head.
   * An arm that holds a pose that was asked for keeps it. Returns false for a name it does not know.
   */
  gesture(name, { amount = 1, side = 0 } = {}) {
    const size = Math.min(1, Math.max(0.2, amount));
    if (HEAD_GESTURES[name]) {
      this.headGesture = { ...HEAD_GESTURES[name], since: this.clock, size, sign: side ? -1 : 1 };
      return true;
    }
    const shape = ARM_GESTURES[name];
    if (!shape) return false;
    for (const [i, arm] of this.arms.entries()) {
      if (!shape.both && i !== (side ? 1 : 0)) continue;
      if (arm.pose) continue;
      arm.gesture = { shape, size, since: this.clock, until: this.clock + shape.hold * (0.8 + 0.4 * size) };
    }
    return true;
  }

  /** Ends the gestures that are being made (the voice stopped): everything goes back to rest. */
  relax() {
    for (const arm of this.arms) {
      if (arm.gesture) arm.gesture.until = Math.min(arm.gesture.until, this.clock + 0.15);
    }
    if (this.headGesture) this.headGesture.seconds = Math.min(this.headGesture.seconds, this.clock - this.headGesture.since + 0.2);
  }

  /** What the gesture of the head adds to its yaw, pitch and roll right now. */
  headOffsets() {
    const offsets = [0, 0, 0];
    const made = this.headGesture;
    if (!made) return offsets;
    const t = this.clock - made.since;
    if (t >= made.seconds) {
      this.headGesture = null;
      return offsets;
    }
    const size = made.amount * made.size;
    if (made.axis === 1) {
      // a nod: down, and back up with a small rebound
      offsets[1] = size * Math.sin((Math.PI * 2 * t) / made.seconds) * (t < made.seconds / 2 ? 1 : 0.25);
    } else if (made.axis === 2) {
      // a tilt to one side, held, then back
      offsets[2] = made.sign * size * smooth(0, 0.3, t) * (1 - smooth(made.seconds - 0.45, made.seconds, t));
    } else {
      // a small shake: to one side, to the other, and still
      offsets[0] = made.sign * size * Math.sin((Math.PI * 4 * t) / made.seconds) * (1 - t / made.seconds);
    }
    return offsets;
  }

  /**
   * Moves the joints of the arms toward what they should be doing: a pose that was asked for, a
   * gesture, or hanging.
   */
  moveArms(pose, delta) {
    const step = Math.min(delta, 0.05);
    this.clock += step;
    for (const arm of this.arms) {
      if (arm.pose && this.clock >= arm.poseUntil) arm.pose = null;
      if (arm.gesture && this.clock >= arm.gesture.until) arm.gesture = null;
      let targets;
      // (for a hand that waves: the two ends of the wave, which the view has to hold both)
      let ends = null;
      let stiffness = POSE_STIFFNESS;
      if (arm.pose) {
        const shape = ARM_POSES[arm.pose];
        const swing = shape.swing ? shape.swing * Math.sin((this.clock - arm.poseSince) * shape.rate * 2.2) : 0;
        targets = [shape.upper, shape.fore + swing, swing * 0.5, 1, 1, 0];
        if (shape.swing) ends = [-1, 1].map((way) => [shape.upper, shape.fore + way * shape.swing, 0, 1, 1, 0]);
      } else if (arm.gesture) {
        const { shape, size, since } = arm.gesture;
        const t = this.clock - since;
        // a larger gesture goes further from rest; a small one is the same shape, nearer to it
        targets = shape.arm.map((value, i) => ARM_REST[i] + (value - ARM_REST[i]) * (shape.whole ? 1 : 0.55 + 0.45 * size));
        if (shape.bounce) targets[1] += shape.bounce * size * Math.sin(t * 11) * Math.exp(-t * 3.2);
        if (shape.swing) {
          const swing = shape.swing * size * Math.sin(t * shape.rate * 2.2);
          ends = [-1, 1].map((way) => targets.map((value, i) => (i === 1 ? value + way * shape.swing * size : value)));
          targets[1] += swing;
          targets[2] += swing * 0.5;
        }
        stiffness = ARM_STIFFNESS;
      } else {
        // A hanging arm is not quite still.
        const idle = 0.008 * Math.sin(this.clock * 0.8 + arm.phase);
        targets = [ARM_REST[0] + idle, ARM_REST[1] + idle * 1.6, 0, 1, 1, 0];
        // coming down from a raised hand is slower than letting a gesture go
        if (arm.angles[0] < 0.7) stiffness = ARM_STIFFNESS * 0.8;
      }
      // A forearm that would reach out of the view even when it is seen as short as SHORT_LEAST
      // is turned up or down until the hand is inside: the view is not taken back for the
      // gestures of talking, and a forearm seen shorter than that loses its lines.
      {
        const { skin } = this;
        const goal = { angles: targets, speeds: [0] };
        const sideways = Math.sin(targets[1]);
        const room = this.reach(goal) - VIEW_EDGE - (this.rig.center - skin.shoulder[0]) - Math.sin(targets[0]) * skin.upperLength * this.upperSeen(goal);
        const long = this.seenLength(skin.foreLength, skin.sleeve, skin.cuff, SHORT_LEAST);
        if (sideways > 0 && long * sideways > room) {
          const fits = Math.asin(Math.max(0, Math.min(1, room / long)));
          targets = [...targets];
          targets[1] = targets[1] < Math.PI / 2 ? fits : Math.PI - fits;
        }
        arm.goal = targets;
        arm.ends = ends ?? [targets];
      }
      // A hand goes up the way a person raises it: the elbow folds early, so the hand rises close
      // to the body instead of swinging out at arm's length. On the way down the upper arm comes
      // first and the elbow opens last. The hand is a moment behind the forearm.
      const rising = targets[0] > arm.angles[0] + 0.03;
      const large = Math.abs(targets[0] - arm.angles[0]) > 0.3;
      // (how short the forearm is seen changes first, so a hand that comes up in front does not
      // swing out to the side at full length on its way)
      const follow = large ? (rising ? [0.75, 2, 1, 2.2, 1, 1] : [1.15, 0.45, 0.8, 2.2, 1, 1]) : [1, 0.9, 0.8, 2.2, 1, 1];
      // and on the way back the forearm comes down before it is seen at full length again
      if (targets[3] > arm.angles[3]) follow[3] = 0.5;
      for (let i = 0; i < 6; i++) {
        const k = stiffness * follow[i];
        arm.speeds[i] += ((targets[i] - arm.angles[i]) * k ** 2 - arm.speeds[i] * 2 * k) * step;
        arm.angles[i] += arm.speeds[i] * step;
      }
      // How much of the forearm is seen (see foreshortening) changes no faster than SHORT_RATE:
      // the view that a raised arm widens can ask for much less or more of it from one frame
      // to the next.
      const wanted = this.shortWanted(arm);
      arm.short = arm.short === undefined ? wanted : arm.short + Math.min(SHORT_RATE * step, Math.max(-SHORT_RATE * step, wanted - arm.short));
    }
    // The view goes toward what the arms are going to need: out at once enough for a hand that
    // is raised, back slowly, so it is not taken out and in again by a hand that waves.
    const needed = Math.max(VIEW.width / 2, ...this.arms.flatMap((arm) => arm.ends.map((angles) => this.reach({ angles, speeds: [0] }))));
    const now = this.viewHalf ?? needed;
    this.viewHalf = now + Math.min(VIEW_RATE[0] * step, Math.max(-VIEW_RATE[1] * step, needed - now));
  }

  resize(width, height) {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.canvas.width = width;
    this.canvas.height = height;
  }

  /**
   * How far from the elbow a place on the forearm is seen when `short` of the forearm is seen.
   * `reach` is how far it is along the forearm. The stretch from the elbow to where the cuff
   * begins (`sleeve`) is seen shorter; the band of the cuff keeps its length; the hand, from
   * `cuff` on, points the way the forearm does, but its fingers are seldom straight along it, so
   * it is seen shorter by half as much.
   */
  seenLength(reach, sleeve, cuff, short) {
    return reach - Math.min(Math.max(0, reach), sleeve) * (1 - short) - Math.max(0, reach - cuff) * (1 - Math.sqrt(short));
  }

  /**
   * How far under the line of a straight arm at this heading the side of the body is, for each
   * step of ROOM.step along the arm from the shoulder joint (0 where the line itself is over the
   * body, ROOM.wide where the body is farther than the sleeve reaches). The body is taken as it
   * is drawn, from its picture.
   */
  roomBeside(part, heading, from, height) {
    if (!this.bodyEdge) {
      // how far from the middle of the figure the body reaches at each height (the narrower side)
      const image = this.images.body;
      const box = this.meta.parts.body;
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(image, 0, 0);
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const rows = Math.ceil(box.h);
      const reach = new Float32Array(rows);
      for (let row = 0; row < rows; row++) {
        const y = Math.min(canvas.height - 1, Math.round((row * canvas.height) / box.h));
        let left = 0;
        while (left < canvas.width && data[4 * (y * canvas.width + left) + 3] < 128) left++;
        let right = canvas.width - 1;
        while (right > left && data[4 * (y * canvas.width + right) + 3] < 128) right--;
        const from = box.x + (left * box.w) / canvas.width;
        const to = box.x + (right * box.w) / canvas.width;
        reach[row] = left >= canvas.width ? 0 : Math.min(this.rig.center - from, to - this.rig.center);
      }
      this.bodyEdge = { top: box.y, reach };
    }
    const { top, reach } = this.bodyEdge;
    const inside = (side, y) => {
      const row = Math.round(y - top);
      return row >= 0 && row < reach.length && side < reach[row];
    };
    const sin = Math.sin(heading);
    const cos = Math.cos(heading);
    const count = Math.ceil((part.upperLength + part.foreLength) / ROOM.step) + 2;
    const room = new Float32Array(count);
    for (let n = 0; n < count; n++) {
      // (out from the middle and down; under the arm is toward the middle and down)
      const side = from + n * ROOM.step * sin;
      const y = height + n * ROOM.step * cos;
      let far = 0;
      while (far < ROOM.wide && !inside(side - far * cos, y + far * sin)) far++;
      room[n] = far;
    }
    // (evened out along the arm, so the sleeve narrows gradually where the body begins)
    for (let pass = 0; pass < 3; pass++) {
      let before = room[0];
      for (let n = 0; n < count - 1; n++) {
        const here = room[n];
        room[n] = (before + 2 * here + room[n + 1]) / 4;
        before = here;
      }
    }
    return room;
  }

  /** How much of the upper arm is seen (1 all of it, less as it leans toward the viewer). */
  upperSeen(arm) {
    return Math.min(1, Math.max(0.5, arm.angles[4] ?? 1));
  }

  /** How far out from the shoulder and how far down the fingertips of an arm are, for a forearm of which `short` is seen. */
  tipFrom(arm, short) {
    const { skin } = this;
    const [upper, fore] = arm.angles;
    const upperLength = skin.upperLength * this.upperSeen(arm);
    const foreLength = this.seenLength(skin.foreLength, skin.sleeve, skin.cuff, short);
    return [Math.sin(upper) * upperLength + Math.sin(fore) * foreLength, Math.cos(upper) * upperLength + Math.cos(fore) * foreLength];
  }

  /** Where the tip of each hand is, in the units of meta.json, from the joints as they are now. */
  handTips() {
    const { skin } = this;
    const center = this.rig.center;
    return this.arms.map((arm, i) => {
      const sign = i === 0 ? -1 : 1;
      const [out, down] = this.tipFrom(arm, this.foreshortening(arm));
      return [center + sign * (center - skin.shoulder[0] + out), skin.shoulder[1] + down];
    });
  }

  /**
   * How much of its length the forearm shows (1 all of it, less as it points toward the viewer).
   * While the view stays where it is (the arm is not raised from the shoulder), a hand that would
   * leave the view to the side is brought in front of the body instead, as someone who talks to
   * a camera keeps their hands in the picture.
   */
  foreshortening(arm) {
    // (it comes to that length at a pace an arm can move at: see moveArms; an arm that is held
    // still has it at once)
    if (arm.short === undefined || arm.speeds.every((speed) => speed === 0)) return this.shortWanted(arm);
    return arm.short;
  }

  shortWanted(arm) {
    const { skin } = this;
    const [upper, fore, , short] = arm.angles;
    const wanted = Math.min(1, Math.max(0.4, short));
    const sideways = Math.sin(fore);
    if (sideways <= 0) return wanted;
    // what is left of the view beyond the elbow, less the cuff and the hand, which stay as long
    const room = this.halfFor(arm) - VIEW_EDGE - (this.rig.center - skin.shoulder[0]) - Math.sin(upper) * skin.upperLength * this.upperSeen(arm);
    // (the least of the forearm that leaves the hand inside, found by halving)
    if (this.seenLength(skin.foreLength, skin.sleeve, skin.cuff, wanted) * sideways <= room) return wanted;
    let low = SHORT_PASSING;
    let high = wanted;
    for (let pass = 0; pass < 8 && high > low; pass++) {
      const middle = (low + high) / 2;
      if (this.seenLength(skin.foreLength, skin.sleeve, skin.cuff, middle) * sideways <= room) low = middle;
      else high = middle;
    }
    return low;
  }

  /**
   * How far to each side of the middle the view has to show for this arm. Only an arm that is
   * raised from the shoulder widens it: the small gestures of talking stay inside the view, and
   * the view stays where it is for them.
   */
  /**
   * How far to each side of the middle the view shows now, as far as this arm has it. While the
   * arms move, the view goes toward what the arms are going to need, no faster than VIEW_RATE
   * (see moveArms), so a hand that swings out on its way does not take the view out and back;
   * arms that are placed without moving (in the tests) have what they need at once.
   */
  halfFor(arm) {
    if (this.viewHalf === undefined || this.arms.every((one) => one.speeds.every((speed) => speed === 0))) return this.reach(arm);
    return this.viewHalf;
  }

  reach(arm) {
    const { skin } = this;
    const [upper, , , short] = arm.angles;
    const half = VIEW.width / 2;
    const tip = this.rig.center - skin.shoulder[0] + this.tipFrom(arm, Math.min(1, Math.max(0.4, short)))[0];
    return half + Math.max(0, tip + HAND_MARGIN - half) * smooth(0.34, 0.7, upper);
  }

  /**
   * The part of the illustration that is shown: from above the hair to the waist, fitted into the
   * narrower side. A raised hand that goes beyond that takes the view a step back.
   */
  frame() {
    const aspect = this.width / this.height;
    const center = this.rig.center;
    let half = VIEW.width / 2;
    let top = VIEW.top;
    for (const [i, [, y]] of this.handTips().entries()) {
      half = Math.max(half, this.halfFor(this.arms[i]));
      top = Math.min(top, top + (y - HAND_MARGIN - top) * smooth(0.5, 1.0, this.arms[i].angles[0]));
    }
    const w = Math.max(2 * half, VIEW.width * aspect);
    // A tall panel keeps the top of the head where it is and shows more of the body below.
    return { x: center - w / 2, y: top, w, h: w / aspect };
  }

  /** Where the chest is in the view, as fractions of its width and height (for the speech bubble). */
  chestAnchor() {
    if (!this.ready || this.width === 0) return null;
    const view = this.frame();
    const { chest } = this.rig;
    return { x: (chest.x - view.x) / view.w, y: (chest.y - view.y) / view.h };
  }

  /**
   * Where the mouth is in the view right now, as fractions of its width and height. It reads the
   * deformed mesh, so it follows the head however the head is moved.
   */
  mouthAnchor() {
    if (!this.ready || this.width === 0 || !this.layers) return null;
    const { rest, positions } = this.layers.face;
    const mouth = this.meta.mouth;
    if (this.mouthVertex === undefined) {
      let best = Infinity;
      for (let k = 0; k < rest.length; k += 2) {
        const distance = (rest[k] - mouth.x) ** 2 + (rest[k + 1] - mouth.y) ** 2;
        if (distance < best) {
          best = distance;
          this.mouthVertex = k;
        }
      }
    }
    const k = this.mouthVertex;
    const view = this.frame();
    return {
      x: (positions[k] + 1) / 2 + (mouth.x - rest[k]) / view.w,
      y: (1 - positions[k + 1]) / 2 + (mouth.y - rest[k + 1]) / view.h,
    };
  }

  /** Moves the mouth toward what the pose asks for, no faster than a mouth moves. */
  moveMouth(pose, delta) {
    const total = pose.vowels.reduce((a, b) => a + b, 0) || 1;
    const open = Math.min(1, Math.max(0, pose.open));
    let jaw = 0;
    let width = 0;
    let round = 0;
    for (const [index, shape] of VOWEL_SHAPES.entries()) {
      const weight = pose.vowels[index] / total;
      jaw += weight * shape.jaw;
      width += weight * shape.width;
      round += weight * shape.round;
    }
    // A closed mouth is the drawn one, whatever vowel the pose still names.
    const targets = [jaw * open * TALK_OPENING, 1 + (width - 1) * open, round * open];
    const mouth = this.mouth;
    const values = [mouth.jaw, mouth.width, mouth.round];
    const steps = Math.max(1, Math.ceil(delta / 0.012));
    const dt = Math.min(delta, 0.1) / steps;
    for (let step = 0; step < steps; step++) {
      for (let i = 0; i < 3; i++) {
        mouth.speeds[i] += ((targets[i] - values[i]) * MOUTH_STIFFNESS ** 2 - mouth.speeds[i] * 2 * MOUTH_STIFFNESS) * dt;
        values[i] += mouth.speeds[i] * dt;
      }
    }
    mouth.jaw = Math.min(1, Math.max(0, values[0]));
    mouth.width = Math.min(1.15, Math.max(0.6, values[1]));
    mouth.round = Math.min(1, Math.max(0, values[2]));
    // The corners of the mouth are up in a smile only while the mouth rests or the face smiles;
    // talking brings them down to the neutral line.
    const talk = Math.min(1, Math.max(0, pose.talk ?? 0));
    const smile = Math.max(1 - talk, smooth(0.45, 0.8, pose.smile));
    const dtSmile = Math.min(delta, 0.05);
    mouth.smileSpeed += ((smile - mouth.smile) * SMILE_STIFFNESS ** 2 - mouth.smileSpeed * 2 * SMILE_STIFFNESS) * dtSmile;
    mouth.smile = Math.min(1, Math.max(0, mouth.smile + mouth.smileSpeed * dtSmile));
  }

  /** The mouth as one outline: the closed line of the illustration, opened by the jaw. */
  paintMouth(context) {
    const { x, y, halfWidth, sag } = this.meta.mouth;
    const { jaw, width, round, smile } = this.mouth;
    // a smile also pulls the corners apart a little
    const w = halfWidth * width * (0.9 + 0.1 * smile);
    const opening = 2 * halfWidth * MAX_OPENING * jaw;
    // The upper lip hardly moves; rounded lips lift it a little. The rest is the lower lip.
    const upper = opening * (0.12 + 0.2 * round);
    const lower = opening - upper;
    // The corners are drawn together and slightly down as the mouth opens, which flattens the smile.
    // In a smile the corners sit above the middle of the line (by sag); a neutral mouth has them
    // level with it. The middle of the line stays where it is drawn.
    const lift = sag * (0.1 + 0.9 * smile);
    const curve = lift * (1 - 0.6 * Math.min(1, jaw * 2));
    const cornerY = y + (sag - lift) + opening * 0.1;
    const edge = (side) => {
      const points = [];
      for (let i = 0; i <= 20; i++) {
        const t = (i / 20) * 2 - 1;
        // from a lens with pointed corners to an ellipse
        const lens = 1 - t * t;
        const profile = lens + (Math.sqrt(lens) - lens) * round;
        const middle = cornerY + curve * lens;
        points.push([x + w * t, middle + (side < 0 ? -upper : lower) * profile]);
      }
      return points;
    };
    const top = edge(-1);
    const bottom = edge(1).reverse();
    const outline = new Path2D();
    for (const [i, [px, py]] of [...top, ...bottom].entries()) {
      if (i === 0) outline.moveTo(px, py);
      else outline.lineTo(px, py);
    }
    outline.closePath();
    context.save();
    if (opening > halfWidth * 0.04) {
      context.fillStyle = MOUTH_INSIDE;
      context.fill(outline);
      context.save();
      context.clip(outline);
      // the tongue rises from the lower lip as the jaw drops
      context.globalAlpha = Math.min(1, opening / (halfWidth * 0.4));
      context.fillStyle = TONGUE;
      context.beginPath();
      context.ellipse(x, cornerY + curve + lower + opening * 0.15, w * 0.6, lower * 0.6, 0, 0, Math.PI * 2);
      context.fill();
      context.restore();
    }
    context.lineJoin = "round";
    context.lineCap = "round";
    context.lineWidth = halfWidth * 0.145;
    context.strokeStyle = LIP_LINE;
    context.stroke(outline);
    context.restore();
  }

  /** Eyes and mouth for this pose, painted over the face. */
  paintFace(pose) {
    const happy = pose.surprise > 0.5 ? 0 : smooth(0.55, 0.9, pose.smile);
    const blink = Math.max(pose.blinkLeft, pose.blinkRight) * (1 - happy);
    const { jaw, width, round, smile } = this.mouth;
    // The canvas is uploaded as a texture only when what it shows has changed.
    const key = [blink, happy, jaw * 4, width * 4, round, smile].map((value) => Math.round(value * 40)).join(",");
    if (key === this.faceKey) return false;
    this.faceKey = key;

    const context = this.faceContext;
    const { parts } = this.meta;
    const k = this.scale;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.clearRect(0, 0, this.face.width, this.face.height);
    context.drawImage(this.images.face, 0, 0);
    // from here on in the units of meta.json, like the mesh
    context.setTransform(k, 0, 0, k, -parts.face.x * k, -parts.face.y * k);
    const put = (name, alpha) => {
      if (alpha <= 0.004) return;
      context.globalAlpha = Math.min(1, alpha);
      context.drawImage(this.images[name], parts[name].x, parts[name].y, parts[name].w, parts[name].h);
    };
    put("blink", blink);
    put("happy", happy);
    put("nomouth", 1);
    context.globalAlpha = 1;
    this.paintMouth(context);
    return true;
  }

  /** Places the parts: the chest breathes, the neck and the head turn, the arms move. */
  deform(pose, delta) {
    const view = this.frame();
    const step = Math.min(delta, 0.05);
    const { rig, unit } = this;
    const skin = this.skins.out;
    const { neck: NECK, face: FACE, chin: CHIN } = rig;
    const centerX = rig.center;
    const shoulderY = skin.shoulder[1];
    // How far each arm is raised above the shoulder (0 level or lower, 1 hand up). A raised arm
    // takes the shoulder up with it, and the body and the head lean a little the other way to
    // keep the balance.
    const raised = this.arms.map((arm) => smooth(1.5, 2.4, arm.angles[0]));
    // How far the shoulder itself goes up, in the units of meta.json: none as the figure stands,
    // more from the first of the way up to level than from the last of it, and more again once
    // the arm is above level, when the collarbone turns up and the cloth of the sleeve gathers
    // on the shoulder. (Measured on a rigged 3D figure, the outline over the shoulder is 0.02 of
    // the height of the figure higher with the arm halfway to level than with it hanging, 0.04
    // with it level and 0.07 with the hand up.)
    const lifts = this.arms.map((arm) => {
      const toLevel = Math.min(1, Math.max(0, (arm.angles[0] - ARM_REST[0]) / (1.6 - ARM_REST[0])));
      return 26 * toLevel * (2 - toLevel) + 13 * smooth(1.3, 2.5, arm.angles[0]);
    });
    // The cuffs and the drawstrings hang: they come after what carries them, like weights on
    // springs, and swing out a little before they settle.
    for (const [i, arm] of this.arms.entries()) {
      const drape = (this.drapes ??= [0, 1].map(() => ({ at: arm.angles[1], speed: 0 })))[i];
      drape.speed += ((arm.angles[1] - drape.at) * 60 - drape.speed * 7) * step;
      drape.at += drape.speed * step;
      drape.behind = Math.max(-0.35, Math.min(0.35, drape.at - arm.angles[1]));
    }
    const balance = raised[0] - raised[1];
    const limits = [HEAD_LIMIT.yaw, HEAD_LIMIT.pitch, HEAD_LIMIT.roll];
    const { angles, speeds } = this.head;
    const added = this.headOffsets();
    for (const [i, target] of [pose.yaw, -pose.pitch, -pose.roll - 0.022 * balance].entries()) {
      const wanted = Math.max(-limits[i], Math.min(limits[i], target + added[i]));
      speeds[i] += ((wanted - angles[i]) * HEAD_STIFFNESS ** 2 - speeds[i] * 2 * HEAD_STIFFNESS) * step;
      angles[i] += speeds[i] * step;
    }
    const roll = angles[2];
    const radius = FACE.rx * HEAD_DEPTH;
    const yaw = radius * Math.sin(angles[0]);
    const pitch = radius * Math.sin(angles[1]);
    const breath = 0.5 + pose.breath / 0.024;
    const bodyRoll = -pose.bodyRoll * 0.6 + 0.006 * balance;
    const shift = pose.x * 250 * unit;
    const cosBody = Math.cos(bodyRoll);
    const sinBody = Math.sin(bodyRoll);

    // What the whole figure does to a point: breathing lifts the shoulders (and everything they
    // carry) while the hem stays, and the body sways a little over the feet, which stay where
    // they are. `height` is where on the body the point hangs.
    const place = (positions, k, x, y, height) => {
      y -= breath * 3.2 * unit * smooth(rig.hem, shoulderY, height);
      const bx = x - centerX;
      const by = y - rig.feet;
      const sway = smooth(rig.feet - 40, shoulderY, height);
      x = centerX + bx * cosBody - by * sinBody * sway + shift * sway;
      y = rig.feet + bx * sinBody * sway + by * cosBody;
      positions[k] = ((x - view.x) / view.w) * 2 - 1;
      positions[k + 1] = 1 - ((y - view.y) / view.h) * 2;
    };
    const turn = (x, y, [jx, jy], cos, sin) => [jx + (x - jx) * cos - (y - jy) * sin, jy + (x - jx) * sin + (y - jy) * cos];

    {
      const { rest, positions } = this.layers.legs;
      for (let k = 0; k < rest.length; k += 2) place(positions, k, rest[k], rest[k + 1], rest[k + 1]);
    }

    // The drawstrings are carried by the chest: they are left behind when it sways and swing after.
    const carried = shift + bodyRoll * 300;
    this.strings ??= { at: carried, speed: 0 };
    this.strings.speed += ((carried - this.strings.at) * 55 - this.strings.speed * 5) * step;
    this.strings.at += this.strings.speed * step;
    const strings = Math.max(-5, Math.min(5, (this.strings.at - carried) * 1.6));

    // How far each arm is above level (see `rise` below).
    const rises = this.arms.map((arm) => smooth(RISE[0], RISE[1], arm.angles[0]));
    const corners = this.arms.map((arm) => smooth(CORNER_RISE[0], CORNER_RISE[1], arm.angles[0]));
    // How far the cloth under each arm is taken, out from the middle and down: from where the
    // side of the body meets the sleeve of a level arm (`WEB.side` out, `WEB.under` below the
    // shoulder joint) to a point on the lower edge of the sleeve as the arm is now.
    const webs = this.arms.map((arm) => {
      const raise = smooth(WEB.from[0], WEB.from[1], arm.angles[0]);
      if (raise <= 0) return null;
      const skin = this.skins.out;
      const along = skin.upperLength * (WEB.reach[0] + (WEB.reach[1] - WEB.reach[0]) * smooth(Math.PI / 2, 2.25, arm.angles[0])) * this.upperSeen(arm);
      const sin = Math.sin(arm.angles[0]);
      const cos = Math.cos(arm.angles[0]);
      const out = centerX - skin.shoulder[0] + along * sin - WEB.sleeve * cos;
      const below = along * cos + WEB.sleeve * sin;
      return [(out - WEB.side) * raise, (below - WEB.under) * raise, raise, along];
    });
    // The neck turns on its base as one piece.
    const neck = [NECK.x, NECK.y];
    const cosNeck = Math.cos(roll * NECK_SHARE);
    const sinNeck = Math.sin(roll * NECK_SHARE);
    {
      const { rest, positions } = this.layers.body;
      for (let k = 0; k < rest.length; k += 2) {
        const x0 = rest[k];
        const y0 = rest[k + 1];
        let x = x0;
        let y = y0;
        const side = Math.abs(x0 - centerX);
        if (y0 < NECK.y && side < NECK.halfWidth) [x, y] = turn(x0, y0, neck, cosNeck, sinNeck);
        // the chest widens a little with the breath
        x += (x0 - centerX) * 0.006 * breath * smooth(shoulderY - 40, shoulderY + 20, y0) * (1 - smooth(shoulderY + 20, rig.hem, y0));
        // a raised arm pulls its shoulder up
        const lift = lifts[x0 < centerX ? 0 : 1];
        if (lift > 0) {
          const lifted = (side, y0) => smooth(26, 72, side) * (1 - smooth(shoulderY, shoulderY + 70, y0)) * smooth(NECK.y - 22, NECK.y + 8, y0);
          const below = y0 - shoulderY;
          const onMark = x0 < centerX ? 0 : smooth(MARK.side[0] - MARK.inner, MARK.side[0], side) * (1 - smooth(MARK.side[1], MARK.side[1] + MARK.round, side)) * smooth(MARK.below[0] - MARK.round, MARK.below[0], below) * (1 - smooth(MARK.below[1], MARK.below[1] + MARK.round, below));
          const own = lifted(side, y0);
          y -= lift * (onMark > 0 ? own + (lifted((MARK.side[0] + MARK.side[1]) / 2, shoulderY + (MARK.below[0] + MARK.below[1]) / 2) - own) * onMark : own);
        }
        // The body is drawn with the top of each shoulder level, out to where the sleeve begins,
        // and without a line along it: under an arm that is level or raised, that corner would
        // stand out beside the hood, so it is lowered toward the joint and stays under the sleeve.
        const rise = corners[x0 < centerX ? 0 : 1];
        if (rise > 0 && y0 < shoulderY) y += (shoulderY - y0) * CORNER_DRAW * rise * smooth(CORNER_FROM[0], CORNER_FROM[1], side);
        // A raised arm takes the cloth under it along: the side of the body, from the waist up,
        // goes out and up to the lower edge of the sleeve.
        const web = webs[x0 < centerX ? 0 : 1];
        if (web && y0 < WEB.waist + shoulderY) {
          const down = Math.min(1, (WEB.waist + shoulderY - y0) / (WEB.waist - WEB.under));
          // (above where it meets the sleeve, the body is under the arm and is left where it is)
          const much = down ** WEB.curve * Math.min(1, Math.max(0, (side - WEB.inner) / (WEB.whole - WEB.inner))) * smooth(shoulderY + WEB.under - WEB.above, shoulderY + WEB.under - WEB.above + 30, y0);
          x += Math.sign(x0 - centerX) * web[0] * much;
          y += web[1] * much;
        }
        // the drawstrings swing under the collar
        if (side < 26 && y0 > NECK.y + 10) x += strings * smooth(NECK.y + 10, NECK.y + 90, y0) * (1 - smooth(NECK.y + 92, NECK.y + 104, y0)) * smooth(26, 16, side);
        place(positions, k, x, y, y0);
      }
    }

    // The head keeps its shape and turns on the top of the neck, which the neck carries along.
    // Turning and nodding move the features across the face, and the hair in front of it a little
    // less; the jaw lowers the chin. The hair comes after the head, and its tips swing.
    const target = roll * 57.3 + angles[0] * 12;
    this.hairSpeed += ((target - this.hair) * 90 - this.hairSpeed * 9) * step;
    this.hair += this.hairSpeed * step;
    const behind = Math.max(-3, Math.min(3, this.hair - target));
    const swing = behind * 1.8 * unit;
    const jawDrop = 2 * this.meta.mouth.halfWidth * MAX_OPENING * this.mouth.jaw * 0.3;
    const top = [NECK.x, NECK.top];
    const headTurn = roll * (1 - NECK_SHARE);
    const tipsFrom = FACE.y + 0.1 * FACE.down;
    for (const name of ["face", "hair"]) {
      const { rest, positions } = this.layers[name];
      const isHair = name === "hair";
      // the hair is up to a degree behind the head
      const angle = headTurn + (isHair ? behind * 0.006 : 0);
      const cosHead = Math.cos(angle);
      const sinHead = Math.sin(angle);
      const depth = isHair ? 0.65 : 1;
      for (let k = 0; k < rest.length; k += 2) {
        const x0 = rest[k];
        const y0 = rest[k + 1];
        let x = x0;
        let y = y0;
        const fy = y0 - FACE.y;
        const distance = Math.hypot((x0 - FACE.x) / FACE.rx, fy / (fy < 0 ? FACE.up : FACE.down));
        const dome = distance < 1 ? (1 - distance * distance) ** 2 : 0;
        x += yaw * dome * depth;
        y += pitch * dome * depth;
        if (isHair) {
          const side = Math.abs(x0 - NECK.x) / FACE.rx;
          x += swing * smooth(tipsFrom, tipsFrom + 46, y0) * smooth(0.34, 0.8, side);
        } else if (jawDrop > 0 && y0 > CHIN.top) {
          const reach = Math.hypot((x0 - CHIN.x) / CHIN.rx, (y0 - CHIN.y) / CHIN.ry);
          if (reach < 1) y += jawDrop * (1 - reach * reach) * smooth(CHIN.top, CHIN.top + 8, y0);
        }
        [x, y] = turn(x, y, top, cosHead, sinHead);
        [x, y] = turn(x, y, neck, cosNeck, sinNeck);
        place(positions, k, x, y, 0);
      }
    }

    // An arm hangs from the shoulder and goes with it. Each of its drawings is turned at the
    // joints from how it is drawn to where the arm is now. Seen from the front, the arm on the
    // left of the picture leaves the body with a positive angle; the other arm is the mirror image.
    const mirror = ([x, y]) => [2 * centerX - x, y];
    // The hanging drawing is the arm as it lies against the body: the side of its sleeve that is
    // toward the body has no outline of its own. So an arm whose elbow bends away from how it
    // hangs is shown by the held-out drawing as well, which has the whole sleeve.
    const change = this.arms.map((arm) => Math.max(
      smooth(ARM_REST[0] + ARM_CHANGE[0], ARM_CHANGE[1], arm.angles[0]),
      smooth(BEND_CHANGE[0], BEND_CHANGE[1], Math.abs(arm.angles[1] - arm.angles[0] - (ARM_REST[1] - ARM_REST[0]))),
    ));
    // What places one drawing of one arm.
    const settings = (kind, i) => {
      const part = this.skins[kind];
      const arm = this.arms[i];
      const right = i === 1;
      const sign = right ? -1 : 1;
      const joint = (point) => (right ? mirror(point) : point);
      const shoulder = joint(part.shoulder);
      const elbow = joint(part.elbow);
      // The drawings do not have their shoulders at quite the same place, nor bones of quite the
      // same length: each takes those of the other as it changes into it, so that the two have
      // their joints at the same places while both are seen.
      const other = this.skins[kind === "down" ? "out" : "down"];
      const toOther = kind === "down" ? change[i] : 1 - change[i];
      const longer = part.upperLength * (other.upperLength / part.upperLength - 1) * toOther;
      const foreMatch = 1 + (other.foreLength / part.foreLength - 1) * toOther;
      const upperAxis = [sign * part.upperAxis[0], part.upperAxis[1]];
      // An upper arm that leans toward the viewer is seen shorter, and the elbow is as much nearer
      // to the shoulder.
      const upperLong = part.upperLength + longer;
      const upperLess = upperLong * (1 - this.upperSeen(arm));
      const short = this.foreshortening(arm);
      const drawn = this.layers[ARM_DRAWINGS.find((entry) => entry[1] === kind && entry[2] === i)[0]];
      const sleeve = drawn.sleeve;
      const cuff = drawn.cuff;
      const move = [sign * (other.shoulder[0] - part.shoulder[0]) * toOther, (other.shoulder[1] - part.shoulder[1]) * toOther];
      const shoulderTurn = sign * (arm.angles[0] - part.upper);
      const along = turn(upperAxis[0], upperAxis[1], [0, 0], Math.cos(shoulderTurn), Math.sin(shoulderTurn));
      return {
        part, shoulder, elbow, upperAxis, longer, foreMatch, move, shoulderTurn, upperLong, upperLess, short, sleeve, cuff, joint: drawn.joint, fold: drawn.fold,
        // How far the arm is below level (1 when it hangs). The held-out drawing has the top of
        // its sleeve well above the joint of the shoulder; as that arm comes down, the cloth
        // above the joint is drawn in toward it, so that the sleeve leaves the shoulder along
        // the slope of the shoulder, as on the sample avatars, and does not stand up from it.
        drop: kind === "out" ? smooth(SHOULDER_DROP[0], SHOULDER_DROP[1], arm.angles[0]) : 0,
        // How much room there is under the line of the arm before the side of the body, at each
        // step along the arm (see ROOM), and how much of what does not fit is drawn in.
        // (from where the shoulder of the drawing is while it changes from the other)
        room: kind === "out" && arm.angles[0] < ROOM.headings[0] ? this.roomBeside(part, arm.angles[0], this.rig.center - (part.shoulder[0] + (other.shoulder[0] - part.shoulder[0]) * toOther), part.shoulder[1] + (other.shoulder[1] - part.shoulder[1]) * toOther) : null,
        fit: smooth(ROOM.headings[0], ROOM.headings[1], arm.angles[0]),
        forearmFits: 1 - smooth(ROOM.straight[0], ROOM.straight[1], Math.abs(arm.angles[1] - arm.angles[0])),
        // How near the arm is to level, or above it. The drawing of the arm fades out where it
        // meets the body, short of the hood: for such an arm that end is taken in toward the body.
        rise: kind === "out" ? rises[i] : 0,
        // (the hanging drawing has the top of the shoulder in it, which goes up just as the body
        // under it does: lifted more, its end by the hood would stand out of the body there)
        liftAsBody: kind === "down",
        downAxis: [sign * part.upperAxis[1], -part.upperAxis[0]],
        axis: [sign * part.foreAxis[0], part.foreAxis[1]],
        bendAxis: [sign * part.bendAxis[0], part.bendAxis[1]],
        // the direction in which a point is moved to bring it nearer the middle of the sleeve
        acrossAxis: [sign * part.bendAxis[1], -part.bendAxis[0]],
        elbowTurn: sign * (arm.angles[1] - arm.angles[0] - (part.fore - part.upper)),
        // which side of the sleeve is on the inside of the bend (the sign of across the arm there)
        bend: Math.abs(arm.angles[1] - arm.angles[0] - (part.fore - part.upper)),
        crook: Math.sign(arm.angles[1] - arm.angles[0] - (part.fore - part.upper)),
        // (only an elbow bent past a right angle has the crease: before that, the sleeves of the
        // upper arm and the forearm meet in the crook and nothing is carried across)
        crease: smooth(1.3, 2.3, Math.abs(arm.angles[1] - arm.angles[0] - (part.fore - part.upper))),
        // (the cloth in the crook is pressed in toward the joint from a smaller bend than that)
        press: smooth(0.6, 1.6, Math.abs(arm.angles[1] - arm.angles[0] - (part.fore - part.upper))),
        // How much of the cloth in the crook is let go unseen. A forearm bent outward lies over
        // the outer half of the upper arm, which is lit differently in the drawing: its end
        // there would be seen as a step of colour with no line, so it goes from a half bend.
        // Bent inward, it lies over the side of the body and stays until the crease is made.
        fade: arm.angles[1] - arm.angles[0] - (part.fore - part.upper) > 0
          ? smooth(0.6, 1.6, Math.abs(arm.angles[1] - arm.angles[0] - (part.fore - part.upper)))
          : smooth(1.3, 2.3, Math.abs(arm.angles[1] - arm.angles[0] - (part.fore - part.upper))),
        gather: smooth(0.3, 1.6, Math.abs(arm.angles[1] - arm.angles[0] - (part.fore - part.upper))),
        // the turn of the elbow that makes the arm straight
        straightTurn: -sign * (part.fore - part.upper),
        // the hand and the cuff are a moment behind the forearm
        wristTurn: sign * (arm.angles[2] + this.drapes[i].behind * 0.8),
        // a forearm that points toward the viewer is seen shorter
        foreScale: foreMatch * short,
        elbowStraight: [elbow[0] + upperAxis[0] * longer, elbow[1] + upperAxis[1] * longer],
        elbowNow: [elbow[0] + upperAxis[0] * (longer - upperLess), elbow[1] + upperAxis[1] * (longer - upperLess)],
        lift: lifts[i],
        // where the shoulder is now, and the directions along and across the upper arm
        origin: [shoulder[0] + move[0], shoulder[1] + move[1]],
        along,
        across: [-along[1], along[0]],
      };
    };
    // Where a point of a drawing of the arm goes. `straight` gives the arm with the elbow and the
    // wrist straight and at its full length, which is how the two drawings are compared.
    const armPoint = (set, points, weights, index, straight) => {
      const { part, shoulder, axis, upperAxis, longer } = set;
      const elbowNow = straight ? set.elbowStraight : set.elbowNow;
      let x = points[2 * index];
      let y = points[2 * index + 1];
      const past = weights.elbow[index];
      {
        // the upper arm at the length the two drawings share, and as much of it as is seen
        const far = Math.min(1, Math.max(0, ((x - shoulder[0]) * upperAxis[0] + (y - shoulder[1]) * upperAxis[1]) / part.upperLength));
        const more = longer - (straight ? 0 : set.upperLess);
        x += upperAxis[0] * more * far;
        y += upperAxis[1] * more * far;
      }
      // The forearm at the length the two drawings share. Of that, the sleeve from the elbow to
      // the cuff is seen shorter when the forearm points toward the viewer; the cuff and the hand
      // are moved with its end and keep their length.
      const short = straight ? 1 : set.short;
      const seen = (reach) => this.seenLength(reach, set.sleeve, set.cuff, short) * set.foreMatch;
      if (past > 0 && (set.foreMatch !== 1 || short !== 1)) {
        const reach = (x - elbowNow[0]) * axis[0] + (y - elbowNow[1]) * axis[1];
        // (Past the elbow every point is moved in full, also where the sleeve is only partly
        // turned with the forearm: moved by that part, a point nearer the elbow would be left
        // further out than one beyond it, and the sleeve would lie folded over itself there.)
        const less = (reach - seen(reach)) * (reach > 0 ? 1 : past);
        x -= axis[0] * less;
        y -= axis[1] * less;
      }
      const hand = weights.wrist[index];
      if (!straight && hand > 0 && set.wristTurn !== 0) {
        const reach = seen(part.wristLength);
        const at = [elbowNow[0] + axis[0] * reach, elbowNow[1] + axis[1] * reach];
        [x, y] = turn(x, y, at, Math.cos(hand * set.wristTurn), Math.sin(hand * set.wristTurn));
      }
      const elbowTurn = past * (straight ? set.straightTurn : set.elbowTurn);
      let point = 0;
      if (!straight && set.gather > 0) {
        // Where the sleeve folds, the cloth is gathered toward the joint before it is turned, the
        // more the sharper the bend: the outside of the elbow then goes round the joint at the
        // width of the sleeve, as the elbow of a thick sleeve does, and does not swing out wider.
        const from = weights.elbowAlong[index];
        // A sleeve that is wider than the joint is drawn in round it there, so the end of the
        // upper arm does not stand out from under the forearm that lies over it.
        if (from > -ELBOW_TAPER && from < set.fold[1] + 16) {
          // (the joint is not in the middle of the sleeve as it is drawn: the sleeve is also moved
          // across so that it is, and goes round the joint as far out on one side as on the other)
          const { middle } = set.joint;
          const across = weights.elbowAcross[index] - middle;
          // (the whole width is made narrower in the same measure, so the line of the outline
          // keeps its thickness)
          const less = (middle + across * (1 - ELBOW_WIDTH)) * set.gather * smooth(-ELBOW_TAPER, 0, from) * (1 - smooth(set.fold[1] * 0.4, set.fold[1] + 16, from));
          x += set.acrossAxis[0] * less;
          y += set.acrossAxis[1] * less;
        }
        if (from > set.fold[0] && from < set.fold[1]) {
          // On the inside of the bend the cloth is pressed into the joint: the edge of the sleeve
          // there runs in toward the joint and out again, which is the crease in the crook of the
          // arm. (Left at its width, that edge would be carried round the joint and be seen as a
          // line bent across the sleeve.)
          const inside = (weights.elbowAcross[index] - set.joint.middle) * set.crook;
          if (inside > 0) {
            const less = Math.min(inside, set.joint.half) * set.crook * CROOK_DEPTH * 4 * past * (1 - past) * set.press;
            x += set.acrossAxis[0] * less;
            y += set.acrossAxis[1] * less;
          }
          // On the outside of the bend the cloth is drawn tight over the point of the elbow: the
          // edges of the upper arm and the forearm run on nearly straight and meet in a corner,
          // as on the sample avatars, and do not go round the joint in an arc. (A corner that
          // would lie far out, when the arm is folded, is cut off.)
          if (inside < 0) {
            const turned = past * set.bend;
            // (the least of the three edges, taken softly, so that where two of them meet the
            // outline turns in a small curve, as a drawn fold of cloth does, and not in a point)
            const edges = [
              1 / Math.cos(Math.min(1.4, turned)),
              1 / Math.cos(Math.min(1.4, set.bend - turned)),
              ELBOW_POINT / Math.cos(Math.min(1.4, Math.abs(turned - set.bend / 2))),
            ];
            const corner = edges.reduce((sum, edge) => sum + edge ** -ELBOW_ROUND, 0) ** (-1 / ELBOW_ROUND);
            // (taken out from the joint once the cloth is turned, below)
            point = (corner - 1) * set.gather * smooth(0, set.joint.half * 0.3, -inside);
          }
          const part = from / (from < 0 ? set.fold[0] : set.fold[1]);
          const less = from * (1 - part * part) * set.gather;
          x -= set.bendAxis[0] * less;
          y -= set.bendAxis[1] * less;
        }
      }
      if (elbowTurn !== 0) [x, y] = turn(x, y, elbowNow, Math.cos(elbowTurn), Math.sin(elbowTurn));
      if (point > 0) {
        x += (x - elbowNow[0]) * point;
        y += (y - elbowNow[1]) * point;
      }
      // (whether the sleeve of the upper arm is behind this point: it is on the shoulder's side of
      // the elbow and within the width of the sleeve there)
      if (!straight && set.fade > 0) {
        const back = -((x - elbowNow[0]) * upperAxis[0] + (y - elbowNow[1]) * upperAxis[1]);
        const off = Math.abs((x - elbowNow[0]) * upperAxis[1] - (y - elbowNow[1]) * upperAxis[0]);
        set.behind = smooth(2, 10, back) * (1 - smooth(set.joint.half * 0.6, set.joint.half * 0.85, off));
      }
      if (set.drop > 0 || set.room) {
        const above = -weights.shoulderAcross[index];
        const along = weights.shoulderAlong[index];
        if (above > 0) {
          const less = above * SHOULDER_DRAW * set.drop * smooth(-50, 0, along) * (1 - smooth(50, 130, along));
          x += set.downAxis[0] * less;
          y += set.downAxis[1] * less;
        } else if (set.room) {
          // Under the arm, the held-out drawing has the full width of the sleeve and the cloth
          // that runs from it down to the side of the body. When the arm hangs, that cloth is
          // folded away between the arm and the body: it is drawn in toward the line of the arm,
          // so the upper arm lies beside the body, as on the sample avatars, and its lower edge
          // is not seen as a line across the front of the body.
          const at = Math.max(0, Math.min(set.room.length - 1.001, along / ROOM.step));
          const here = Math.floor(at);
          const room = set.room[here] + (set.room[here + 1] - set.room[here]) * (at - here);
          // (and a little way in over the body, so that no background shows between them)
          const keep = Math.max(ROOM.least, Math.min(1, (room + ROOM.over) / ROOM.wide));
          // (The forearm of a bent arm is not beside the body as the upper arm is. It comes to its
          // own measure over a stretch past the elbow, ROOM.past: changed at the elbow, the under
          // edge of the sleeve has a step there, which is seen where it meets the body.)
          const part = 1 + (set.forearmFits - 1) * smooth(0, ROOM.past, along - set.part.upperLength);
          const less = -above * (1 - keep) * set.fit * part * smooth(-70, -20, along);
          x -= set.downAxis[0] * less;
          y -= set.downAxis[1] * less;
        }
      }
      if (set.rise > 0) {
        // The end of the sleeve is taken in under the edge of the hood, so that the line along
        // the top of the sleeve runs up to the hood and does not stop short of it.
        const inward = RISE_IN * set.rise * (1 - smooth(RISE_REACH[0], RISE_REACH[1], weights.shoulderAlong[index]));
        x -= upperAxis[0] * inward;
        y -= upperAxis[1] * inward;
      }
      const upper = weights.shoulder[index];
      const whole = upper * set.shoulderTurn;
      if (whole !== 0) [x, y] = turn(x, y, shoulder, Math.cos(whole), Math.sin(whole));
      x += set.move[0] * upper;
      y += set.move[1] * upper - set.lift * (set.liftAsBody ? smooth(26, 72, Math.abs(points[2 * index] - this.rig.center)) * smooth(NECK.y - 22, NECK.y + 8, points[2 * index + 1]) : smooth(-40, 10, weights.shoulderAlong[index]));
      return [x, y];
    };
    // Where the outline of a drawing of the arm is when the arm is held straight: for each point
    // of it, how far along the arm from the shoulder and how far across.
    const measure = (set, { rest, weights }) => {
      const count = rest.length / 2;
      const along = new Float32Array(count);
      const across = new Float32Array(count);
      let end = 0;
      for (let index = 0; index < count; index++) {
        const [x, y] = armPoint(set, rest, weights, index, true);
        along[index] = (x - set.origin[0]) * set.along[0] + (y - set.origin[1]) * set.along[1];
        across[index] = (x - set.origin[0]) * set.across[0] + (y - set.origin[1]) * set.across[1];
        if (along[index] > end) end = along[index];
      }
      return { along, across, end };
    };
    // The two edges of the arm from those points: how far each is from the line of the arm, at
    // steps along it from the shoulder to the fingers. `where` takes a place along this drawing
    // to the place along the arm that the two drawings share.
    const edges = ({ along, across }, where) => {
      const top = new Float32Array(EDGE_STEPS).fill(-Infinity);
      const bottom = new Float32Array(EDGE_STEPS).fill(Infinity);
      for (let index = 0; index < along.length; index++) {
        const at = Math.floor((where(along[index]) - EDGE_FROM) / EDGE_STEP);
        if (at < 0 || at >= EDGE_STEPS) continue;
        if (across[index] > top[at]) top[at] = across[index];
        if (across[index] < bottom[at]) bottom[at] = across[index];
      }
      // a step the drawing does not reach takes the edge of the nearest one it does
      let first = 0;
      while (first < EDGE_STEPS && top[first] === -Infinity) first++;
      let last = first;
      for (let at = first; at < EDGE_STEPS; at++) {
        if (top[at] === -Infinity) { top[at] = top[last]; bottom[at] = bottom[last]; } else last = at;
      }
      for (let at = 0; at < first && first < EDGE_STEPS; at++) { top[at] = top[first]; bottom[at] = bottom[first]; }
      for (const line of [top, bottom]) {
        for (let pass = 0; pass < 2; pass++) {
          let before = line[0];
          for (let at = 0; at < EDGE_STEPS - 1; at++) {
            const here = line[at];
            line[at] = (before + 2 * here + line[at + 1]) / 4;
            before = here;
          }
        }
      }
      return { top, bottom };
    };
    const edgeAt = (line, s) => {
      const at = Math.min(EDGE_STEPS - 1.001, Math.max(0, (s - EDGE_FROM) / EDGE_STEP - 0.5));
      const from = Math.floor(at);
      return line[from] + (line[from + 1] - line[from]) * (at - from);
    };
    // While one drawing of an arm changes into the other, the two are given the same outline.
    // With the arm held straight, the elbow, the end of the cuff and the fingertips of each
    // drawing are taken to where they lie between the two, and at each place along the arm each
    // edge of each drawing is moved across the arm to where it lies between the two: nearer the
    // hanging drawing at first, nearer the held-out one at the end. So nothing of the outline is
    // anywhere else in the next picture, whichever drawing is seen.
    const matched = (i) => {
      const mix = change[i];
      const names = { down: ARM_DRAWINGS.find((entry) => entry[1] === "down" && entry[2] === i)[0], out: ARM_DRAWINGS.find((entry) => entry[1] === "out" && entry[2] === i)[0] };
      const made = {};
      for (const kind of ["down", "out"]) {
        const set = settings(kind, i);
        const elbow = set.part.upperLength + set.longer;
        made[kind] = { set, elbow, cuff: elbow + this.layers[names[kind]].cuff * set.foreMatch, points: measure(set, this.layers[names[kind]].outline) };
      }
      const cuff = made.down.cuff + (made.out.cuff - made.down.cuff) * mix;
      const end = made.down.points.end + (made.out.points.end - made.down.points.end) * mix;
      const result = {};
      for (const kind of ["down", "out"]) {
        const own = made[kind];
        const where = (s) => {
          if (s <= own.elbow) return s;
          if (s < own.cuff) return own.elbow + ((s - own.elbow) * (cuff - own.elbow)) / (own.cuff - own.elbow);
          return cuff + ((s - own.cuff) * (end - cuff)) / Math.max(1, own.points.end - own.cuff);
        };
        result[kind] = { where, ...edges(own.points, where) };
      }
      return result;
    };
    const lines = {};
    for (const hand of this.hands) {
      hand.wide = null;
      hand.covered = null;
      // (whether the hand was drawn in the last picture, and is in this one)
      hand.was = hand.now;
      hand.now = false;
    }
    for (const [name, kind, i] of ARM_DRAWINGS) {
      const layer = this.layers[name];
      // One drawing is always there in full, so the arm is never seen through: the held-out one
      // comes in over the hanging one, and only then does the hanging one go.
      // (With the elbow bent the two outlines are a little apart, and a drawing that is half
      // there is seen as a second, fainter outline: so one takes the place of the other at
      // once, at ARM_SWAP of the change.)
      layer.opacity = (kind === "down") === (change[i] < ARM_SWAP) ? 1 : 0;
      // (the held-out drawing is placed from the start of the change, for the hand that is held by it)
      if (layer.opacity <= 0 && !(kind === "out" && change[i] > 0)) continue;
      const { rest, positions, weights } = layer;
      const set = settings(kind, i);
      const changing = change[i] > 0 && change[i] < 1;
      if (changing) lines[i] ??= matched(i);
      const own = changing ? lines[i][kind] : null;
      const mix = change[i];
      // a forearm that is seen shorter is as much shorter in what is added along it
      const seen = set.foreScale / set.foreMatch;
      // where a point of the drawing is now
      const now = (rest, weights, index) => {
        let [x, y] = armPoint(set, rest, weights, index, false);
        if (changing) {
          const [sx, sy] = armPoint(set, rest, weights, index, true);
          const s = (sx - set.origin[0]) * set.along[0] + (sy - set.origin[1]) * set.along[1];
          const a = (sx - set.origin[0]) * set.across[0] + (sy - set.origin[1]) * set.across[1];
          const shared = own.where(s);
          const top = edgeAt(own.top, shared);
          const bottom = edgeAt(own.bottom, shared);
          const topDown = edgeAt(lines[i].down.top, shared);
          const bottomDown = edgeAt(lines[i].down.bottom, shared);
          const topNow = topDown + (edgeAt(lines[i].out.top, shared) - topDown) * mix;
          // (The edge on the side of the body goes to that of the held-out drawing early: the
          // hanging drawing ends where the body hid the sleeve as it was drawn, and an arm that
          // leaves the side would have that end stand away from the body, with the background
          // between them; the held-out drawing has the whole sleeve, as wide as there is room
          // for beside the body: see ROOM.)
          const bottomNow = bottomDown + (edgeAt(lines[i].out.bottom, shared) - bottomDown) * smooth(0, ROOM.early, mix);
          const wide = top - bottom;
          const scale = wide > 6 ? Math.min(2.5, Math.max(0.4, (topNow - bottomNow) / wide)) : 1;
          const moved = (topNow + bottomNow) / 2 + (a - (top + bottom) / 2) * scale - a;
          const further = (shared - s) * seen;
          // past the elbow and the wrist, along and across the arm are turned as they are
          const turned = weights.elbow[index] * (set.elbowTurn - set.straightTurn) + weights.wrist[index] * set.wristTurn;
          const [dx, dy] = turn(set.across[0] * moved + set.along[0] * further, set.across[1] * moved + set.along[1] * further, [0, 0], Math.cos(turned), Math.sin(turned));
          x += dx;
          y += dy;
        }
        return [x, y];
      };
      // (the hand of the hanging drawing gives way to the hand that is a part of its own early in the change)
      // (this one is there in full before that one goes, so that nothing is seen through a hand)
      // (the two are the same hand, so one takes the other's place at once: nothing is seen through either)
      const handIn = change[i] > 0 ? 1 : 0;
      if (kind === "down") {
        // How far the arm has left the side, for the line along its sleeve there (see SIDE_LINE):
        // it is away before the held-out drawing begins to come in.
        const arm = this.arms[i];
        layer.lined = Math.max(
          smooth(0, SIDE_LINE.by, change[i]),
          smooth(SIDE_LINE.up[0], SIDE_LINE.up[1], arm.angles[0] - ARM_REST[0]),
          smooth(SIDE_LINE.bend[0], SIDE_LINE.bend[1], Math.abs(arm.angles[1] - arm.angles[0] - (ARM_REST[1] - ARM_REST[0]))),
        );
        layer.texture = handIn ? layer.textures.bare : layer.lined > 0 ? layer.textures.away : layer.textures.whole;
      }
      if (kind === "out") this.placeHand(i, layer, handIn, delta, now, (positions, k, x, y) => place(positions, k, x, y, shoulderY));
      for (let k = 0; k < rest.length; k += 2) {
        const index = k >> 1;
        const [x, y] = now(rest, weights, index);
        // The crease in the crook of a far-bent elbow is the edge of the sleeve run in toward
        // the joint; there the cloth is pressed so close that the line of the edge would be
        // seen in pieces. It is let go thin and out toward the joint instead, as a drawn crease
        // ends. (What is behind it there is the sleeve of the upper arm.)
        let shown = 1;
        const through = weights.elbow[index];
        if (set.fade > 0 && through > 0 && through < 1) {
          const inside = (weights.elbowAcross[index] - set.joint.middle) * set.crook;
          // (before the crease is made, only where the upper arm is behind, so nothing is seen through)
          // (and not the line along the edge of the sleeve: without it the end of the forearm there is a step with no line)
          const edge = smooth(set.joint.half * CROOK_LINE[0], set.joint.half * CROOK_LINE[1], inside);
          if (inside > 0) shown = 1 - Math.max(set.crease, set.fade * set.behind * (1 - edge)) * Math.min(1, 8 * through * (1 - through)) * smooth(set.joint.half * 0.3, set.joint.half * 0.6, inside);
        }
        // Where the sleeve of a raised arm lies over the cloth that the body brings out to it,
        // the two are one cloth: the lower half of the sleeve goes unseen toward the body, so
        // its lower line ends where the side of the body meets it and is not carried on across
        // the body, and the colours of the two run into each other.
        // Where the under side of the sleeve of a lowered arm lies over the body, near the
        // shoulder, the two are one cloth: it goes unseen from the side of the body inward, so
        // its line ends at the side of the body and is not carried on across it.
        if (set.room && set.fit > 0) {
          const below = weights.shoulderAcross[index];
          if (below > ROOM.lower[0]) {
            const row = Math.round(y - this.bodyEdge.top);
            const over = row >= 0 && row < this.bodyEdge.reach.length ? this.bodyEdge.reach[row] - Math.abs(x - this.rig.center) : 0;
            shown *= 1 - set.fit * smooth(0, ROOM.merge, over) * smooth(ROOM.lower[0], ROOM.lower[1], below) * (1 - smooth(set.part.upperLength * ROOM.near[0], set.part.upperLength * ROOM.near[1], weights.shoulderAlong[index]));
          }
        }
        if (kind === "out" && webs[i]) {
          const below = weights.shoulderAcross[index];
          if (below > WEB.lower[0]) shown *= 1 - webs[i][2] * (1 - smooth(WEB.fade[0] * webs[i][3], WEB.fade[1] * webs[i][3], weights.shoulderAlong[index])) * smooth(WEB.lower[0], WEB.lower[1], below);
        }
        layer.seen[index] = shown;
        place(positions, k, x, y, shoulderY);
      }
    }
  }

  /** The ways the arm and its hand face (see armTurn). */
  handTurn(arm) {
    // (as the gesture has the forearm, not as it is drawn shorter to keep the hand in the view:
    // that does not turn the hand)
    return armTurn([arm.angles[0], arm.angles[1], arm.angles[2], Math.min(1, Math.max(0.4, arm.angles[3])), this.upperSeen(arm), arm.angles[5]]);
  }

  /**
   * Puts the hand of an arm at the end of its held-out drawing (see HAND). `opacity` is how much
   * of it is seen, `now` gives where a point of that drawing is, `place` puts a point in the view.
   */
  placeHand(i, layer, opacity, delta, now, place) {
    const hand = this.hands[i];
    const { rest, weights, length } = layer.hand;
    const wrist = now(rest, weights, 0);
    const tip = now(rest, weights, 1);
    const reach = Math.hypot(tip[0] - wrist[0], tip[1] - wrist[1]);
    const along = [(tip[0] - wrist[0]) / reach, (tip[1] - wrist[1]) / reach];
    const across = [along[1], -along[0]];
    // the ways the palm and the thumb face, as they are seen in the picture
    // (the hand comes round to them at its own pace; an arm that is held still has it there at once)
    const wanted = this.handTurn(this.arms[i]);
    // (as has a hand that was not there in the last picture)
    const still = !(delta > 0) || !hand.turned || !hand.was || this.arms[i].speeds.every((speed) => speed === 0);
    hand.now = true;
    const near = still ? 1 : 1 - Math.exp(-delta * HAND.quick);
    hand.turned ??= { palm: [...wanted.palm], thumb: [...wanted.thumb] };
    for (const part of ["palm", "thumb"]) hand.turned[part] = hand.turned[part].map((value, n) => value + (wanted[part][n] - value) * near);
    const turned = hand.turned;
    const seen = (v) => (i === 0 ? -v[0] : v[0]) * across[0] - v[1] * across[1];
    const thumb = seen(turned.thumb);
    const palm = seen(turned.palm);
    // The flat picture is as wide as the thumb is seen to the side of the fingers, and turned
    // over with it; the one from the side keeps its width and has its palm on the side the palm
    // faces.
    // (One picture takes the place of the other at once, where the two are as wide: a hand of
    // which two pictures are seen through each other is not a hand. It goes back at a smaller
    // width than it came, so it does not go to and fro about one width.)
    const fromThumb = turned.thumb[2] >= 0;
    const past = ([back, forth], was) => (still || !hand.was ? Math.abs(thumb) > (back + forth) / 2 : Math.abs(thumb) > (was ? back : forth));
    hand.open = past(HAND.flat, hand.open);
    const flat = hand.open ? 1 : 0;
    // Between the relaxed hand of the standing drawing and the open hand, the hand is seen half
    // open for a part of the turn (see HAND.half), so the fingers do not open within one picture.
    hand.wide2 = past(HAND.half, hand.wide2);
    const half = hand.open && fromThumb && !hand.wide2;
    hand.facing = palm === 0 ? hand.facing ?? 1 : Math.sign(palm);
    // A picture is held by one of its rows at a place on the arm, and is as large whatever the
    // arm does (less as the forearm points toward the viewer, as the hand of the drawing is):
    // the flat pictures and the one from the edge by their fingertips at the fingertips of the
    // arm, the one from the side of the thumb, which is the relaxed hand of the standing
    // drawing, by where it leaves the cuff. Above the row where it bends, a picture goes the way
    // of the fingers; the piece of the forearm below that row goes the way of the forearm, into
    // the cuff, and ends short of where the sleeve is drawn again over it (see HAND.inside).
    const again = now(rest, weights, 2);
    const cuff = now(rest, weights, 3);
    const size = HAND.larger * Math.sqrt(this.foreshortening(this.arms[i]));
    const gl = this.gl;
    hand.covered = Infinity;
    const put = (quad, wide, row, at, bend) => {
      const joint = [at[0] + along[0] * (row - bend) * size, at[1] + along[1] * (row - bend) * size];
      const back = Math.hypot(again[0] - joint[0], again[1] - joint[1]);
      const into = back > 1 ? [(again[0] - joint[0]) / back, (again[1] - joint[1]) / back] : [-along[0], -along[1]];
      const sides = into[1] * across[0] - into[0] * across[1] < 0 ? [-into[1], into[0]] : [into[1], -into[0]];
      // (and no more than HAND.tuck inside the cuff: while one drawing of the arm changes into
      // the other, only the cuffs of the two are sure to lie over it in full)
      const tucked = Math.max(0, (cuff[0] - joint[0]) * into[0] + (cuff[1] - joint[1]) * into[1]) + HAND.tuck;
      const end = Math.min(HAND.size[1], bend + Math.max(0, Math.min(back - HAND.inside, tucked)) / size);
      hand.covered = Math.min(hand.covered, back - (end - bend) * size);
      for (let corner = 0; corner < 6; corner++) {
        const x = ((corner & 1) * HAND.size[0] - HAND.wrist[0]) * wide * HAND.larger;
        const [way, side, far] = corner >> 1 === 2 ? [into, sides, (end - bend) * size] : [along, across, corner >> 1 === 0 ? bend * size : 0];
        place(quad.positions, 2 * corner, joint[0] + side[0] * x + way[0] * far, joint[1] + side[1] * x + way[1] * far);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, quad.uvBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array([0, 0, 1, 0, 0, bend / HAND.size[1], 1, bend / HAND.size[1], 0, end / HAND.size[1], 1, end / HAND.size[1]]));
    };
    // (the row of a flat picture that is at the joint of the wrist)
    const joint = HAND.wrist[1] + ((HAND.larger - 1) * length) / HAND.larger;
    const tips = HAND.wrist[1] - length;
    hand.flat.texture = hand.pictures[(half ? "half" : "") + (turned.palm[2] >= 0 ? "palm" : "back")];
    // (the picture from the side is there in full under the flat one until that is)
    hand.flat.opacity = opacity * flat;
    // how wide the hand is drawn, in parts of the width of the flat pictures
    hand.wide = Math.max(HAND.thin[fromThumb ? "side" : "edge"], Math.abs(thumb));
    // (the half-open picture is drawn as wide as it is, and held by its wrist where that of the open one is)
    if (half) put(hand.flat, thumb < 0 ? -1 : 1, joint, [tip[0] - along[0] * (joint - tips) * size, tip[1] - along[1] * (joint - tips) * size], joint);
    else put(hand.flat, (thumb < 0 ? -1 : 1) * hand.wide, tips, tip, joint);
    hand.thin.texture = hand.pictures[fromThumb ? "side" : "edge"];
    hand.thin.opacity = flat < 1 ? opacity : 0;
    if (fromThumb) put(hand.thin, -hand.facing, HAND.base, [cuff[0] + along[0] * HAND.out * size, cuff[1] + along[1] * HAND.out * size], HAND.base);
    else put(hand.thin, hand.facing, tips, tip, joint);
  }

  render(pose, delta) {
    if (!this.ready || this.width === 0) return;
    const gl = this.gl;
    this.moveMouth(pose, delta);
    this.moveArms(pose, delta);
    if (this.paintFace(pose)) {
      gl.bindTexture(gl.TEXTURE_2D, this.layers.face.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.face);
    }
    this.deform(pose, delta);
    gl.viewport(0, 0, this.width, this.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const draw = (layer, from = 0) => {
      const opacity = layer.opacity ?? 1;
      if (opacity <= 0) return;
      gl.uniform1f(this.opacity, opacity);
      if (layer.seen) {
        gl.bindBuffer(gl.ARRAY_BUFFER, layer.seenBuffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, layer.seen);
        gl.enableVertexAttribArray(this.attributes.o);
        gl.vertexAttribPointer(this.attributes.o, 1, gl.FLOAT, false, 0, 0);
      } else {
        gl.disableVertexAttribArray(this.attributes.o);
        gl.vertexAttrib1f(this.attributes.o, 1);
      }
      gl.bindTexture(gl.TEXTURE_2D, layer.texture);
      gl.bindBuffer(gl.ARRAY_BUFFER, layer.uvBuffer);
      gl.vertexAttribPointer(this.attributes.t, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, layer.positionBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, layer.positions);
      gl.vertexAttribPointer(this.attributes.p, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, layer.indexBuffer);
      gl.drawElements(gl.TRIANGLES, layer.count - from, gl.UNSIGNED_SHORT, 2 * from);
    };
    for (const name of LAYERS) {
      const layer = this.layers[name];
      // (the line along the side of a hanging sleeve that has left the body comes in over it)
      const drawn = (layer, from = 0) => {
        draw(layer, from);
        if (!layer.textures || !(layer.lined > 0) || (layer.opacity ?? 1) <= 0) return;
        const [texture, opacity] = [layer.texture, layer.opacity];
        layer.texture = layer.textures.lined;
        layer.opacity = layer.lined;
        draw(layer, from);
        layer.texture = texture;
        layer.opacity = opacity;
      };
      drawn(layer);
      // The hand of an arm is drawn over the drawings of the arm, and the ends of their sleeves
      // again over the hand: the hand comes out of the cuff, and lies over whatever of the arm
      // is behind it.
      if (!layer.hand) continue;
      const side = ARM_DRAWINGS.find((entry) => entry[0] === name)[2];
      if (!this.hands[side].now) continue;
      const hanging = this.layers[ARM_DRAWINGS.find((entry) => entry[1] === "down" && entry[2] === side)[0]];
      draw(this.hands[side].thin);
      draw(this.hands[side].flat);
      // (Until the held-out drawing is there in full, the sleeve that is seen is the hanging
      // one, which with a bent elbow lies a little apart from it: the lower half of that sleeve
      // is then drawn over the hand, so none of the forearm of the hand is seen on it.)
      drawn(hanging, (layer.opacity ?? 1) < 1 ? hanging.foreFrom : hanging.cuffFrom);
      draw(layer, layer.cuffFrom);
    }
  }
}
