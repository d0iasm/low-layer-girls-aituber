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
const CELL = { legs: 16, body: 7, armrd: 4, armld: 4, armr: 5, arml: 5, face: 4, hair: 4 };
// An arm has two drawings: `down`, as it hangs when the figure stands at ease, and `out`, held
// out to the side. Both are turned to the same joints, so they lie on each other, and the one
// nearer to where the arm is now is shown; between these headings of the upper arm one changes
// into the other.
const ARM_DRAWINGS = [["armrd", "down", 0], ["armld", "down", 1], ["armr", "out", 0], ["arml", "out", 1]];
const ARM_CHANGE = [0.62, 1.08];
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
// The four numbers of an arm are the headings of the upper arm and the forearm, the turn of the
// hand on the wrist, and the length of the forearm as it is seen (less than 1 when it points
// toward the viewer). An arm at rest is the arm of the standing drawing, as it is drawn.
const ARM_REST = [0.28, 0, 0, 1];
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
// Which arms a pose moves; the first arm is the avatar's own right, on the left of the picture.
const POSES = {
  RIGHT_UP: ["up", null], LEFT_UP: [null, "up"], BOTH_UP: ["up", "up"],
  RIGHT_WAVE: ["wave", null], LEFT_WAVE: [null, "wave"], BOTH_WAVE: ["wave", "wave"],
  DOWN: ["down", "down"],
};
// Gestures that go with talking (see gesture.js for when each is made). The arm ones give the
// four numbers of an arm at the height of the gesture and how long it is held, in seconds; a
// forearm that comes toward the viewer is drawn shorter. `beat` marks a word with a small bounce.
const ARM_GESTURES = {
  // the forearm comes up in front, the hand open to the side
  beat: { arm: [0.31, 1.05, 0.1, 0.62], hold: 0.9, bounce: 0.1 },
  // both hands apart: this much, all of it
  open: { arm: [0.33, 1.2, 0.2, 0.6], hold: 1.3, both: true },
  // a hand held up beside the shoulder: one, first, look
  count: { arm: [0.28, 2.75, 0, 0.74], hold: 1.2, bounce: 0.06 },
  // a hand on the chest: I, me
  chest: { arm: [0.3, -2.2, -0.2, 0.55], hold: 1.2 },
  // a small wave beside the shoulder
  // (the hand goes up whatever the size, which only changes the swing)
  wave: { arm: [0.26, 3.0, 0, 0.66], hold: 1.5, swing: 0.24, rate: 2.9, whole: true },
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
    // Each arm: its four numbers (see ARM_REST) with their speeds, the pose being held and the
    // gesture being made.
    this.arms = [0, 1].map(() => ({
      phase: Math.random() * 6.28, angles: [...ARM_REST], speeds: [0, 0, 0, 0],
      pose: null, poseUntil: 0, poseSince: 0, gesture: null,
    }));
    this.headGesture = null;
    this.clock = 0;
    this.hair = 0;
    this.hairSpeed = 0;
    this.faceKey = "";
    // jaw, width and roundness of the mouth, each with its speed
    this.mouth = { jaw: 0, width: 1, round: 0, speeds: [0, 0, 0], smile: 1, smileSpeed: 0 };
    const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: true });
    if (!gl) throw new Error("WebGL を使えません。");
    this.gl = gl;
  }

  async load() {
    const meta = await (await fetch(`${this.assets}meta.json`, { cache: "no-store" })).json();
    const images = await Promise.all(PARTS.map((name) => loadImage(`${this.assets}${name}.png`)));
    this.meta = meta;
    this.rig = meta.rig;
    this.images = Object.fromEntries(PARTS.map((name, i) => [name, images[i]]));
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
      "attribute vec2 p;attribute vec2 t;varying vec2 v;void main(){v=t;gl_Position=vec4(p,0.,1.);}"));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER,
      "precision mediump float;varying vec2 v;uniform sampler2D s;uniform float a;void main(){gl_FragColor=texture2D(s,v)*a;}"));
    gl.linkProgram(program);
    gl.useProgram(program);
    this.attributes = { p: gl.getAttribLocation(program, "p"), t: gl.getAttribLocation(program, "t") };
    this.opacity = gl.getUniformLocation(program, "a");
    gl.enableVertexAttribArray(this.attributes.p);
    gl.enableVertexAttribArray(this.attributes.t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

    // Each part has a mesh over its own box and its own picture.
    this.layers = {};
    this.positions = {};
    for (const name of LAYERS) {
      const box = this.meta.parts[name];
      const nx = Math.max(2, Math.ceil(box.w / CELL[name]));
      const ny = Math.max(2, Math.ceil(box.h / CELL[name]));
      const count = (nx + 1) * (ny + 1);
      const rest = new Float32Array(count * 2);
      const uv = new Float32Array(count * 2);
      const indices = [];
      for (let j = 0; j <= ny; j++) {
        for (let i = 0; i <= nx; i++) {
          const k = j * (nx + 1) + i;
          rest[2 * k] = box.x + (box.w * i) / nx;
          rest[2 * k + 1] = box.y + (box.h * j) / ny;
          uv[2 * k] = i / nx;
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
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.images[name]);
      this.positions[name] = positions;
      this.layers[name] = {
        rest, positions, texture, count: indices.length,
        uvBuffer: buffer(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW),
        positionBuffer: buffer(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW),
        indexBuffer: buffer(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW),
      };
    }
    this.weighArms();
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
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
      const weigh = (rest) => {
        const count = rest.length / 2;
        const weights = { shoulderAlong: new Float32Array(count), shoulder: new Float32Array(count), elbow: new Float32Array(count), wrist: new Float32Array(count) };
        for (let k = 0; k < count; k++) {
          const x = side === 1 ? 2 * center - rest[2 * k] : rest[2 * k];
          const y = rest[2 * k + 1];
          const along = (x - skin.shoulder[0]) * upper[0] + (y - skin.shoulder[1]) * upper[1];
          // The cloth on the shoulder stays with the body, and the sleeve comes round to the arm
          // over a stretch below it: on the inside of the turn the cloth is pressed together, on
          // the outside it is drawn out, as a sleeve does.
          weights.shoulderAlong[k] = along;
          weights.shoulder[k] = kind === "down" ? smooth(-30, 40, along) : smooth(-16, 34, along);
          // The sleeve folds over a short stretch at the elbow, and the hand turns where it leaves
          // the cuff; the stretches between the joints keep their shape.
          weights.elbow[k] = smooth(-20, 20, (x - skin.elbow[0]) * bend[0] + (y - skin.elbow[1]) * bend[1]);
          weights.wrist[k] = smooth(-14, 6, (x - skin.wrist[0]) * fore[0] + (y - skin.wrist[1]) * fore[1]);
        }
        return weights;
      };
      layer.weights = weigh(layer.rest);
      // The outline of the drawing, a point for each unit of meta.json along it. While one drawing
      // of the arm changes into the other, these say where the edge of each is (see deform).
      const { edge, pixels } = this.trace(name);
      layer.outline = { rest: edge, weights: weigh(edge) };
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
    }
  }

  /** The points on the edge of a part and all of its pixels, in the units of meta.json. */
  trace(name) {
    const box = this.meta.parts[name];
    const width = Math.round(box.w);
    const height = Math.round(box.h);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(this.images[name], 0, 0, width, height);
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
      let stiffness = POSE_STIFFNESS;
      if (arm.pose) {
        const shape = ARM_POSES[arm.pose];
        const swing = shape.swing ? shape.swing * Math.sin((this.clock - arm.poseSince) * shape.rate * 2.2) : 0;
        targets = [shape.upper, shape.fore + swing, swing * 0.5, 1];
      } else if (arm.gesture) {
        const { shape, size, since } = arm.gesture;
        const t = this.clock - since;
        // a larger gesture goes further from rest; a small one is the same shape, nearer to it
        targets = shape.arm.map((value, i) => ARM_REST[i] + (value - ARM_REST[i]) * (shape.whole ? 1 : 0.55 + 0.45 * size));
        if (shape.bounce) targets[1] += shape.bounce * size * Math.sin(t * 11) * Math.exp(-t * 3.2);
        if (shape.swing) {
          const swing = shape.swing * size * Math.sin(t * shape.rate * 2.2);
          targets[1] += swing;
          targets[2] += swing * 0.5;
        }
        stiffness = ARM_STIFFNESS;
      } else {
        // A hanging arm is not quite still.
        const idle = 0.008 * Math.sin(this.clock * 0.8 + arm.phase);
        targets = [ARM_REST[0] + idle, ARM_REST[1] + idle * 1.6, 0, 1];
        // coming down from a raised hand is slower than letting a gesture go
        if (arm.angles[0] < 0.7) stiffness = ARM_STIFFNESS * 0.8;
      }
      // A hand goes up the way a person raises it: the elbow folds early, so the hand rises close
      // to the body instead of swinging out at arm's length. On the way down the upper arm comes
      // first and the elbow opens last. The hand is a moment behind the forearm.
      const rising = targets[0] > arm.angles[0] + 0.03;
      const large = Math.abs(targets[0] - arm.angles[0]) > 0.3;
      // (how short the forearm is seen changes first, so a hand that comes up in front does not
      // swing out to the side at full length on its way)
      const follow = large ? (rising ? [1, 1.45, 1, 2.2] : [1, 0.62, 0.8, 2.2]) : [1, 0.9, 0.8, 2.2];
      // and on the way back the forearm comes down before it is seen at full length again
      if (targets[3] > arm.angles[3]) follow[3] = 0.5;
      for (let i = 0; i < 4; i++) {
        const k = stiffness * follow[i];
        arm.speeds[i] += ((targets[i] - arm.angles[i]) * k ** 2 - arm.speeds[i] * 2 * k) * step;
        arm.angles[i] += arm.speeds[i] * step;
      }
    }
  }

  resize(width, height) {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.canvas.width = width;
    this.canvas.height = height;
  }

  /** Where the tip of each hand is, in the units of meta.json, from the joints as they are now. */
  handTips() {
    const { skin } = this;
    const center = this.rig.center;
    return this.arms.map((arm, i) => {
      const sign = i === 0 ? -1 : 1;
      const [upper, fore] = arm.angles;
      const short = this.foreshortening(arm);
      const out = Math.sin(upper) * skin.upperLength + Math.sin(fore) * skin.foreLength * short;
      const down = Math.cos(upper) * skin.upperLength + Math.cos(fore) * skin.foreLength * short;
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
    const { skin } = this;
    const [upper, fore, , short] = arm.angles;
    const wanted = Math.min(1, Math.max(0.4, short));
    const sideways = Math.sin(fore) * skin.foreLength;
    if (sideways <= 0) return wanted;
    const room = this.reach(arm) - HAND_MARGIN - (this.rig.center - skin.shoulder[0]) - Math.sin(upper) * skin.upperLength;
    return Math.min(wanted, Math.max(0.3, room / sideways));
  }

  /**
   * How far to each side of the middle the view has to show for this arm. Only an arm that is
   * raised from the shoulder widens it: the small gestures of talking stay inside the view, and
   * the view stays where it is for them.
   */
  reach(arm) {
    const { skin } = this;
    const [upper, fore, , short] = arm.angles;
    const half = VIEW.width / 2;
    const tip = this.rig.center - skin.shoulder[0] + Math.sin(upper) * skin.upperLength + Math.sin(fore) * skin.foreLength * Math.min(1, Math.max(0.4, short));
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
      half = Math.max(half, this.reach(this.arms[i]));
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
        if (lift > 0) y -= lift * smooth(26, 72, side) * (1 - smooth(shoulderY, shoulderY + 70, y0)) * smooth(NECK.y - 22, NECK.y + 8, y0);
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
    const change = this.arms.map((arm) => smooth(ARM_CHANGE[0], ARM_CHANGE[1], arm.angles[0]));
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
      const move = [sign * (other.shoulder[0] - part.shoulder[0]) * toOther, (other.shoulder[1] - part.shoulder[1]) * toOther];
      const shoulderTurn = sign * (arm.angles[0] - part.upper);
      const along = turn(upperAxis[0], upperAxis[1], [0, 0], Math.cos(shoulderTurn), Math.sin(shoulderTurn));
      return {
        part, shoulder, elbow, upperAxis, longer, foreMatch, move, shoulderTurn,
        axis: [sign * part.foreAxis[0], part.foreAxis[1]],
        elbowTurn: sign * (arm.angles[1] - arm.angles[0] - (part.fore - part.upper)),
        // the turn of the elbow that makes the arm straight
        straightTurn: -sign * (part.fore - part.upper),
        // the hand and the cuff are a moment behind the forearm
        wristTurn: sign * (arm.angles[2] + this.drapes[i].behind * 0.8),
        // a forearm that points toward the viewer is seen shorter
        foreScale: foreMatch * this.foreshortening(arm),
        elbowNow: [elbow[0] + upperAxis[0] * longer, elbow[1] + upperAxis[1] * longer],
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
      const { part, shoulder, axis, upperAxis, longer, elbowNow } = set;
      let x = points[2 * index];
      let y = points[2 * index + 1];
      const past = weights.elbow[index];
      if (longer !== 0) {
        // the upper arm at the length the two drawings share
        const far = Math.min(1, Math.max(0, ((x - shoulder[0]) * upperAxis[0] + (y - shoulder[1]) * upperAxis[1]) / part.upperLength));
        x += upperAxis[0] * longer * far;
        y += upperAxis[1] * longer * far;
      }
      const foreScale = straight ? set.foreMatch : set.foreScale;
      if (foreScale !== 1 && past > 0) {
        const reach = (x - elbowNow[0]) * axis[0] + (y - elbowNow[1]) * axis[1];
        x -= axis[0] * reach * (1 - foreScale) * past;
        y -= axis[1] * reach * (1 - foreScale) * past;
      }
      const hand = weights.wrist[index];
      if (!straight && hand > 0 && set.wristTurn !== 0) {
        const reach = part.wristLength * foreScale;
        const at = [elbowNow[0] + axis[0] * reach, elbowNow[1] + axis[1] * reach];
        [x, y] = turn(x, y, at, Math.cos(hand * set.wristTurn), Math.sin(hand * set.wristTurn));
      }
      const elbowTurn = past * (straight ? set.straightTurn : set.elbowTurn);
      if (elbowTurn !== 0) [x, y] = turn(x, y, elbowNow, Math.cos(elbowTurn), Math.sin(elbowTurn));
      const upper = weights.shoulder[index];
      const whole = upper * set.shoulderTurn;
      if (whole !== 0) [x, y] = turn(x, y, shoulder, Math.cos(whole), Math.sin(whole));
      x += set.move[0] * upper;
      y += set.move[1] * upper - set.lift * smooth(-40, 10, weights.shoulderAlong[index]);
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
    for (const [name, kind, i] of ARM_DRAWINGS) {
      const layer = this.layers[name];
      // One drawing is always there in full, so the arm is never seen through: the held-out one
      // comes in over the hanging one, and only then does the hanging one go.
      layer.opacity = kind === "down" ? 1 - smooth(0.5, 1, change[i]) : smooth(0, 0.5, change[i]);
      if (layer.opacity <= 0) continue;
      const { rest, positions, weights } = layer;
      const set = settings(kind, i);
      const changing = change[i] > 0 && change[i] < 1;
      if (changing) lines[i] ??= matched(i);
      const own = changing ? lines[i][kind] : null;
      const mix = change[i];
      // a forearm that is seen shorter is as much shorter in what is added along it
      const seen = set.foreScale / set.foreMatch;
      for (let k = 0; k < rest.length; k += 2) {
        const index = k >> 1;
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
          const bottomNow = bottomDown + (edgeAt(lines[i].out.bottom, shared) - bottomDown) * mix;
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
        place(positions, k, x, y, shoulderY);
      }
    }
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
    for (const name of LAYERS) {
      const layer = this.layers[name];
      const opacity = layer.opacity ?? 1;
      if (opacity <= 0) continue;
      gl.uniform1f(this.opacity, opacity);
      gl.bindTexture(gl.TEXTURE_2D, layer.texture);
      gl.bindBuffer(gl.ARRAY_BUFFER, layer.uvBuffer);
      gl.vertexAttribPointer(this.attributes.t, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, layer.positionBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, layer.positions);
      gl.vertexAttribPointer(this.attributes.p, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, layer.indexBuffer);
      gl.drawElements(gl.TRIANGLES, layer.count, gl.UNSIGNED_SHORT, 0);
    }
  }
}
