// The 2D avatar of the debug view: an illustration cut into parts that turn on joints, the way a
// skeleton does (in the manner of Live2D). It takes the same pose that drives the VRM model.
//
// The parts in avatar2d/ are cut from the illustration by scripts/avatar2d/build_assets.py:
// body.png is the figure without head and arms (with the neck and the hood the head hides),
// arms.png the sleeves and hands, head.png the face and the hair. blink.png and happy.png replace
// the eyes, and nomouth.png covers the drawn mouth with skin. The mouth itself is drawn here, as
// one shape that opens the way a jaw does: the upper lip stays where it is and the lower lip goes
// down with the chin.
//
// Bones do not bend: the head and the neck keep their shape and only turn, the neck on its base
// and the head on the top of the neck; an arm turns at the shoulder, the elbow and the wrist.

const PARTS = ["body", "arms", "head", "blink", "happy", "nomouth"];
const LAYERS = ["body", "arms", "head"];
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
const GRID_X = 56;
const GRID_Y = 76;
// Places in the illustration, in its pixels.
// The neck turns on its base inside the collar, and the head on the top of the neck (the joint
// under the skull, which a front view shows between the mouth and the chin).
const NECK = { x: 448, y: 258, top: 205, halfWidth: 30 };
// The middle of the face and the reach of the skull around it, for turning and nodding.
const FACE = { x: 447, y: 172, rx: 118, up: 128, down: 70 };
// How far turning and nodding move the features across the face. The outline of the head stays.
const HEAD_RADIUS = 40;
// Limits of the head against the shoulders, in radians: a person who is standing and talking
// stays well inside the range of the neck.
const HEAD_LIMIT = { yaw: 0.2, pitch: 0.12, roll: 0.09 };
// The share of a tilt that the neck takes at its base; the head does the rest on top of it.
const NECK_SHARE = 0.4;
// The head follows the pose like a damped spring, so a turn takes about a third of a second.
const HEAD_STIFFNESS = 9;
// Joints of the arm on the left of the picture; the other arm is its mirror image.
const ARM = { shoulder: [352, 300], elbow: [334, 458], wrist: [283, 610] };
// Largest angles of a gesture, in radians. The shoulder lifts the arm away from the body, the
// elbow bends the forearm toward the front of the body (an elbow does not bend outward), and the
// hand turns a little on the wrist either way.
const ARM_REACH = { shoulder: 0.14, elbow: 0.55, wrist: 0.22 };
// A gesture takes about a third of a second to form, like the head.
const ARM_STIFFNESS = 8;
// Poses asked for by name. The angles are those of the avatar's own right arm (the picture's
// left): the shoulder lifts the arm away from the body and the elbow carries the forearm up.
// Raising an arm overhead takes most of a second, so a pose moves on a softer spring.
const POSE_STIFFNESS = 5.5;
const ARM_POSES = {
  up: { shoulder: 1.75, elbow: 1.24, wrist: 0, seconds: 10 },
  // waving: the upper arm out to the side, the forearm swinging on the elbow
  wave: { shoulder: 1.2, elbow: 1.55, wrist: 0, swing: 0.3, rate: 2.6, seconds: 4.5 },
};
// Which arms a pose moves; the first arm is the avatar's own right.
const POSES = {
  RIGHT_UP: ["up", null], LEFT_UP: [null, "up"], BOTH_UP: ["up", "up"],
  RIGHT_WAVE: ["wave", null], LEFT_WAVE: [null, "wave"], BOTH_WAVE: ["wave", "wave"],
  DOWN: ["down", "down"],
};
// How fast the corners of the mouth move between the smile and the neutral line.
const SMILE_STIFFNESS = 10;
const CHIN = { x: 447, y: 224, rx: 46, ry: 26, top: 200 };
const FEET_Y = 1175;
// A little below the collarbone, where the speech bubble goes.
const CHEST = { x: 448, y: 318 };
// What a view shows at least: the bust, from just above the hair.
const BUST = { width: 540, height: 540, top: -18 };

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
    // how far each arm is into a gesture (0 = hanging), with its speed, and what it is heading for
    this.arms = [0, 1].map(() => ({
      value: 0, speed: 0, target: 0, until: 0, lift: 0.6, phase: Math.random() * 6.28,
      // shoulder, elbow and wrist angles with their speeds, and the pose being held
      angles: [0, 0, 0], speeds: [0, 0, 0], pose: null, poseUntil: 0, poseSince: 0,
    }));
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
    this.images = Object.fromEntries(PARTS.map((name, i) => [name, images[i]]));
    this.face = document.createElement("canvas");
    this.face.width = meta.width;
    this.face.height = meta.height;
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
      "precision mediump float;varying vec2 v;uniform sampler2D s;void main(){gl_FragColor=texture2D(s,v);}"));
    gl.linkProgram(program);
    gl.useProgram(program);

    const { width, height } = this.meta;
    const count = (GRID_X + 1) * (GRID_Y + 1);
    this.rest = new Float32Array(count * 2);
    this.positions = Object.fromEntries(LAYERS.map((name) => [name, new Float32Array(count * 2)]));
    const uv = new Float32Array(count * 2);
    const indices = [];
    for (let j = 0; j <= GRID_Y; j++) {
      for (let i = 0; i <= GRID_X; i++) {
        const k = j * (GRID_X + 1) + i;
        this.rest[2 * k] = (width * i) / GRID_X;
        this.rest[2 * k + 1] = (height * j) / GRID_Y;
        uv[2 * k] = i / GRID_X;
        uv[2 * k + 1] = j / GRID_Y;
        if (i < GRID_X && j < GRID_Y) indices.push(k, k + 1, k + GRID_X + 1, k + 1, k + GRID_X + 2, k + GRID_X + 1);
      }
    }
    this.indexCount = indices.length;
    this.weighArms();
    const attribute = (name, data, usage) => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, usage);
      const location = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
      return buffer;
    };
    attribute("t", uv, gl.STATIC_DRAW);
    this.positionBuffer = attribute("p", this.positions.body, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this.textures = {};
    for (const name of LAYERS) {
      this.textures[name] = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.textures[name]);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      // the head is painted again whenever the face changes
      if (name !== "head") gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.images[name]);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
  }

  /** For each vertex of the arms: how much it is past the elbow and past the wrist. */
  weighArms() {
    const centerX = this.meta.width / 2;
    const count = this.rest.length / 2;
    this.elbowWeights = new Float32Array(count);
    this.wristWeights = new Float32Array(count);
    const unit = (a, b) => {
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    };
    const upper = unit(ARM.shoulder, ARM.elbow);
    const fore = unit(ARM.elbow, ARM.wrist);
    const bend = unit([0, 0], [upper[0] + fore[0], upper[1] + fore[1]]);
    for (let k = 0; k < count; k++) {
      // the right arm is measured as its mirror image
      const x = centerX - Math.abs(this.rest[2 * k] - centerX);
      const y = this.rest[2 * k + 1];
      // The sleeve folds over a short stretch at the elbow, and the hand turns where it leaves
      // the cuff; the stretches between the joints keep their shape.
      this.elbowWeights[k] = smooth(-24, 24, (x - ARM.elbow[0]) * bend[0] + (y - ARM.elbow[1]) * bend[1]);
      this.wristWeights[k] = smooth(0, 14, (x - ARM.wrist[0]) * fore[0] + (y - ARM.wrist[1]) * fore[1]);
    }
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
      arm.poseSince = this.clock;
      arm.poseUntil = kind === "down" ? 0 : this.clock + ARM_POSES[kind].seconds;
    }
    return true;
  }

  /**
   * Moves the joints of the arms toward what they should be doing: a pose that was asked for, a
   * small gesture while talking, or hanging.
   */
  moveArms(pose, delta) {
    const step = Math.min(delta, 0.05);
    this.clock += step;
    const talk = Math.min(1, Math.max(0, pose.talk ?? 0));
    for (const arm of this.arms) {
      if (arm.pose && this.clock >= arm.poseUntil) arm.pose = null;
      if (this.clock >= arm.until) {
        // While talking, a gesture is held for a second or two; in between the arm hangs.
        const gesturing = talk > 0.5 && Math.random() < 0.6;
        arm.target = gesturing ? 0.35 + 0.65 * Math.random() : 0;
        // some gestures are mostly the forearm, others take the whole arm away from the side
        if (gesturing) arm.lift = 0.25 + 0.75 * Math.random();
        arm.until = this.clock + (gesturing ? 0.7 + 1.3 * Math.random() : 0.5 + 1.5 * Math.random());
      }
      const wanted = Math.min(1, Math.max(0, arm.target * talk));
      arm.speed += ((wanted - arm.value) * ARM_STIFFNESS ** 2 - arm.speed * 2 * ARM_STIFFNESS) * step;
      arm.value += arm.speed * step;

      let targets;
      let stiffness = POSE_STIFFNESS;
      if (arm.pose) {
        const shape = ARM_POSES[arm.pose];
        const swing = shape.swing ? shape.swing * Math.sin((this.clock - arm.poseSince) * shape.rate * 2.2) : 0;
        targets = [shape.shoulder, shape.elbow + swing, shape.wrist + swing * 0.5];
        if (shape.swing) stiffness = ARM_STIFFNESS;
      } else {
        // A gesture: the arm leaves the side and the forearm comes toward the front of the body
        // (an elbow does not bend outward). A hanging arm is not quite still.
        const gesture = arm.value;
        const idle = 0.006 * Math.sin(this.clock * 0.8 + arm.phase);
        const wave = Math.sin(this.clock * 2.3 + arm.phase) * gesture;
        targets = [
          ARM_REACH.shoulder * gesture * arm.lift + idle,
          -ARM_REACH.elbow * gesture,
          ARM_REACH.wrist * (0.4 * gesture + 0.6 * wave),
        ];
      }
      for (let i = 0; i < 3; i++) {
        arm.speeds[i] += ((targets[i] - arm.angles[i]) * stiffness ** 2 - arm.speeds[i] * 2 * stiffness) * step;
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

  /** The part of the illustration that is shown: the bust fitted into the narrower side. */
  frame() {
    const aspect = this.width / this.height;
    const w = Math.max(BUST.width, BUST.height * aspect);
    // A tall panel keeps the top of the head where it is and shows more of the body below.
    return { x: this.meta.width / 2 - w / 2, y: BUST.top, w, h: w / aspect };
  }

  /** Where the chest is in the view, as fractions of its width and height (for the speech bubble). */
  chestAnchor() {
    if (!this.ready || this.width === 0) return null;
    const view = this.frame();
    return { x: (CHEST.x - view.x) / view.w, y: (CHEST.y - view.y) / view.h };
  }

  /**
   * Where the mouth is in the view right now, as fractions of its width and height. It reads the
   * deformed mesh, so it follows the head however the head is moved.
   */
  mouthAnchor() {
    if (!this.ready || this.width === 0 || !this.rest || !this.positions) return null;
    const { rest } = this;
    const positions = this.positions.head;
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
    if (opening > 0.6) {
      context.fillStyle = MOUTH_INSIDE;
      context.fill(outline);
      context.save();
      context.clip(outline);
      // the tongue rises from the lower lip as the jaw drops
      context.globalAlpha = Math.min(1, opening / 6);
      context.fillStyle = TONGUE;
      context.beginPath();
      context.ellipse(x, cornerY + curve + lower + opening * 0.15, w * 0.6, lower * 0.6, 0, 0, Math.PI * 2);
      context.fill();
      context.restore();
    }
    context.lineJoin = "round";
    context.lineCap = "round";
    context.lineWidth = 2.1;
    context.strokeStyle = LIP_LINE;
    context.stroke(outline);
    context.restore();
  }

  /** Eyes and mouth for this pose, painted over the base illustration. */
  paintFace(pose) {
    const happy = pose.surprise > 0.5 ? 0 : smooth(0.55, 0.9, pose.smile);
    const blink = Math.max(pose.blinkLeft, pose.blinkRight) * (1 - happy);
    const { jaw, width, round, smile } = this.mouth;
    // The canvas is uploaded as a texture only when what it shows has changed.
    const key = [blink, happy, jaw * 4, width * 4, round, smile].map((value) => Math.round(value * 40)).join(",");
    if (key === this.faceKey) return false;
    this.faceKey = key;

    const context = this.faceContext;
    const { parts, width: imageWidth, height: imageHeight } = this.meta;
    context.globalAlpha = 1;
    context.clearRect(0, 0, imageWidth, imageHeight);
    context.drawImage(this.images.head, 0, 0);
    const put = (name, alpha) => {
      if (alpha <= 0.004) return;
      context.globalAlpha = Math.min(1, alpha);
      context.drawImage(this.images[name], parts[name].x, parts[name].y);
    };
    put("blink", blink);
    put("happy", happy);
    put("nomouth", 1);
    context.globalAlpha = 1;
    this.paintMouth(context);
    return true;
  }

  /** Places the parts: the chest breathes, the neck and the head turn, the arms gesture. */
  deform(pose, delta) {
    const view = this.frame();
    const step = Math.min(delta, 0.05);
    const limits = [HEAD_LIMIT.yaw, HEAD_LIMIT.pitch, HEAD_LIMIT.roll];
    const { angles, speeds } = this.head;
    for (const [i, target] of [pose.yaw, -pose.pitch, -pose.roll].entries()) {
      const wanted = Math.max(-limits[i], Math.min(limits[i], target));
      speeds[i] += ((wanted - angles[i]) * HEAD_STIFFNESS ** 2 - speeds[i] * 2 * HEAD_STIFFNESS) * step;
      angles[i] += speeds[i] * step;
    }
    const roll = angles[2];
    const yaw = HEAD_RADIUS * Math.sin(angles[0]);
    const pitch = HEAD_RADIUS * Math.sin(angles[1]);
    const breath = 0.5 + pose.breath / 0.024;
    const bodyRoll = -pose.bodyRoll * 0.6;
    const shift = pose.x * 250;
    const centerX = this.meta.width / 2;
    const cosBody = Math.cos(bodyRoll);
    const sinBody = Math.sin(bodyRoll);
    const { rest } = this;

    // What the whole figure does to a point: breathing lifts the shoulders (and everything they
    // carry) while the hem stays, and the body sways a little around the feet. `height` is where
    // on the body the point hangs.
    const place = (positions, k, x, y, height) => {
      y -= breath * 3.2 * smooth(640, 300, height);
      const bx = x - centerX;
      const by = y - FEET_Y;
      x = centerX + bx * cosBody - by * sinBody + shift * smooth(FEET_Y, 300, height);
      y = FEET_Y + bx * sinBody + by * cosBody;
      positions[k] = ((x - view.x) / view.w) * 2 - 1;
      positions[k + 1] = 1 - ((y - view.y) / view.h) * 2;
    };
    const turn = (x, y, [jx, jy], cos, sin) => [jx + (x - jx) * cos - (y - jy) * sin, jy + (x - jx) * sin + (y - jy) * cos];

    // The neck turns on its base as one piece.
    const neck = [NECK.x, NECK.y];
    const cosNeck = Math.cos(roll * NECK_SHARE);
    const sinNeck = Math.sin(roll * NECK_SHARE);
    const body = this.positions.body;
    for (let k = 0; k < rest.length; k += 2) {
      const x0 = rest[k];
      const y0 = rest[k + 1];
      let x = x0;
      let y = y0;
      if (y0 < NECK.y && Math.abs(x0 - NECK.x) < NECK.halfWidth) [x, y] = turn(x0, y0, neck, cosNeck, sinNeck);
      // the chest widens a little with the breath
      x += (x0 - centerX) * 0.006 * breath * smooth(250, 330, y0) * (1 - smooth(330, 640, y0));
      place(body, k, x, y, y0);
    }

    // The head keeps its shape and turns on the top of the neck, which the neck carries along.
    // Turning and nodding move the features across the face; the jaw lowers the chin.
    const target = roll * 57.3 + angles[0] * 12;
    this.hairSpeed += ((target - this.hair) * 90 - this.hairSpeed * 9) * step;
    this.hair += this.hairSpeed * step;
    const swing = Math.max(-3, Math.min(3, (this.hair - target) * 1.8));
    const jawDrop = 2 * this.meta.mouth.halfWidth * MAX_OPENING * this.mouth.jaw * 0.3;
    const top = [NECK.x, NECK.top];
    const cosHead = Math.cos(roll * (1 - NECK_SHARE));
    const sinHead = Math.sin(roll * (1 - NECK_SHARE));
    const head = this.positions.head;
    for (let k = 0; k < rest.length; k += 2) {
      const x0 = rest[k];
      const y0 = rest[k + 1];
      let x = x0;
      let y = y0;
      const fy = y0 - FACE.y;
      const distance = Math.hypot((x0 - FACE.x) / FACE.rx, fy / (fy < 0 ? FACE.up : FACE.down));
      const dome = distance < 1 ? (1 - distance * distance) ** 2 : 0;
      x += yaw * dome;
      y += pitch * dome;
      // the tips of the hair swing behind the head
      const side = Math.abs(x0 - NECK.x);
      x += swing * smooth(175, 245, y0) * smooth(40, 95, side) * (1 - smooth(120, 160, side));
      if (jawDrop > 0 && y0 > CHIN.top) {
        const reach = Math.hypot((x0 - CHIN.x) / CHIN.rx, (y0 - CHIN.y) / CHIN.ry);
        if (reach < 1) y += jawDrop * (1 - reach * reach) * smooth(CHIN.top, CHIN.top + 12, y0);
      }
      [x, y] = turn(x, y, top, cosHead, sinHead);
      [x, y] = turn(x, y, neck, cosNeck, sinNeck);
      place(head, k, x, y, 0);
    }

    // An arm hangs from the shoulder and goes with it. Seen from the front, the picture's left
    // arm leaves the body with a positive angle and its forearm comes forward with a negative
    // one; the right arm is the mirror image.
    const arms = this.positions.arms;
    const mirror = ([x, y]) => [2 * centerX - x, y];
    for (let k = 0; k < rest.length; k += 2) {
      const index = k >> 1;
      const right = rest[k] > centerX;
      const sign = right ? -1 : 1;
      const arm = this.arms[right ? 1 : 0];
      const joint = (point) => (right ? mirror(point) : point);
      const turns = [
        [joint(ARM.wrist), this.wristWeights[index] * sign * arm.angles[2]],
        [joint(ARM.elbow), this.elbowWeights[index] * sign * arm.angles[1]],
        [joint(ARM.shoulder), sign * arm.angles[0]],
      ];
      let x = rest[k];
      let y = rest[k + 1];
      for (const [point, angle] of turns) {
        if (angle !== 0) [x, y] = turn(x, y, point, Math.cos(angle), Math.sin(angle));
      }
      place(arms, k, x, y, ARM.shoulder[1]);
    }
  }

  render(pose, delta) {
    if (!this.ready || this.width === 0) return;
    const gl = this.gl;
    this.moveMouth(pose, delta);
    this.moveArms(pose, delta);
    if (this.paintFace(pose)) {
      gl.bindTexture(gl.TEXTURE_2D, this.textures.head);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.face);
    }
    this.deform(pose, delta);
    gl.viewport(0, 0, this.width, this.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    for (const name of LAYERS) {
      gl.bindTexture(gl.TEXTURE_2D, this.textures[name]);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.positions[name]);
      gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
    }
  }
}
