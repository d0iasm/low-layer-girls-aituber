// The 2D avatar of the debug view: one illustration deformed on a mesh (in the manner of Live2D).
// It takes the same pose that drives the VRM model.
//
// The parts in avatar2d/ are cut from the illustration by scripts/avatar2d/build_assets.py:
// base.png is the whole figure, blink.png and happy.png replace the eyes, and nomouth.png covers
// the drawn mouth with skin. The mouth itself is drawn here, as one shape that opens the way a
// jaw does: the upper lip stays where it is and the lower lip goes down with the chin.

const PARTS = ["base", "blink", "happy", "nomouth"];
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
const GRID_X = 28;
const GRID_Y = 38;
// Places in the illustration, in its pixels.
// The neck leaves the collar at its base; the head tilts around that point. Above the chin the
// head is rigid, and the neck between the two bends.
const NECK = { x: 448, y: 252, chin: 224 };
// The middle of the face and the reach of the skull around it, for turning and nodding.
const FACE = { x: 447, y: 172, rx: 118, up: 128, down: 70 };
// How far the surface of the face is from the axis the head turns on.
const HEAD_RADIUS = 72;
// Limits of the head against the shoulders, in radians: a person who is standing and talking
// stays well inside the range of the neck.
const HEAD_LIMIT = { yaw: 0.2, pitch: 0.12, roll: 0.1 };
// The head follows the pose like a damped spring, so a turn takes about a third of a second.
const HEAD_STIFFNESS = 9;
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
    this.hair = 0;
    this.hairSpeed = 0;
    this.faceKey = "";
    // jaw, width and roundness of the mouth, each with its speed
    this.mouth = { jaw: 0, width: 1, round: 0, speeds: [0, 0, 0] };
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
    this.positions = new Float32Array(count * 2);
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
    this.positionBuffer = attribute("p", this.positions, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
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
    const { rest, positions } = this;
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
  }

  /** The mouth as one outline: the closed line of the illustration, opened by the jaw. */
  paintMouth(context) {
    const { x, y, halfWidth, sag } = this.meta.mouth;
    const { jaw, width, round } = this.mouth;
    const w = halfWidth * width;
    const opening = 2 * halfWidth * MAX_OPENING * jaw;
    // The upper lip hardly moves; rounded lips lift it a little. The rest is the lower lip.
    const upper = opening * (0.12 + 0.2 * round);
    const lower = opening - upper;
    // The corners are drawn together and slightly down as the mouth opens, which flattens the smile.
    const cornerY = y + opening * 0.1;
    const curve = sag * (1 - 0.6 * Math.min(1, jaw * 2));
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
    const { jaw, width, round } = this.mouth;
    // The canvas is uploaded as a texture only when what it shows has changed.
    const key = [blink, happy, jaw * 4, width * 4, round].map((value) => Math.round(value * 40)).join(",");
    if (key === this.faceKey) return false;
    this.faceKey = key;

    const context = this.faceContext;
    const { parts, width: imageWidth, height: imageHeight } = this.meta;
    context.globalAlpha = 1;
    context.clearRect(0, 0, imageWidth, imageHeight);
    context.drawImage(this.images.base, 0, 0);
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

  /** Moves the mesh: the head turns on the neck, the chest breathes, the body sways. */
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
    // Turning and nodding move the face across the skull; the outline of the head stays.
    const yaw = HEAD_RADIUS * Math.sin(angles[0]);
    const pitch = HEAD_RADIUS * Math.sin(angles[1]);
    const breath = 0.5 + pose.breath / 0.024;
    const bodyRoll = -pose.bodyRoll * 0.6;
    const shift = pose.x * 250;

    // The hair tips follow the head with a spring, so they swing behind its movement.
    const target = roll * 57.3 + angles[0] * 12;
    this.hairSpeed += ((target - this.hair) * 90 - this.hairSpeed * 9) * step;
    this.hair += this.hairSpeed * step;
    const swing = Math.max(-3, Math.min(3, (this.hair - target) * 1.8));

    const jawDrop = 2 * this.meta.mouth.halfWidth * MAX_OPENING * this.mouth.jaw * 0.3;
    const cosHead = Math.cos(roll);
    const sinHead = Math.sin(roll);
    const cosBody = Math.cos(bodyRoll);
    const sinBody = Math.sin(bodyRoll);
    const centerX = this.meta.width / 2;
    const { rest, positions } = this;
    for (let k = 0; k < rest.length; k += 2) {
      const x0 = rest[k];
      const y0 = rest[k + 1];
      let x = x0;
      let y = y0;
      const head = 1 - smooth(NECK.chin, NECK.y, y0);
      if (head > 0) {
        const dx = x0 - NECK.x;
        const dy = y0 - NECK.y;
        const fy = y0 - FACE.y;
        const distance = Math.hypot((x0 - FACE.x) / FACE.rx, fy / (fy < 0 ? FACE.up : FACE.down));
        const dome = distance < 1 ? (1 - distance * distance) ** 2 : 0;
        x += head * (dx * cosHead - dy * sinHead - dx) + yaw * dome;
        y += head * (dx * sinHead + dy * cosHead - dy) + pitch * dome;
        const side = Math.abs(dx);
        x += swing * smooth(175, 245, y0) * smooth(40, 95, side) * (1 - smooth(120, 160, side));
      }
      // The chin goes down with the jaw.
      if (jawDrop > 0 && y0 > CHIN.top) {
        const distance = Math.hypot((x0 - CHIN.x) / CHIN.rx, (y0 - CHIN.y) / CHIN.ry);
        if (distance < 1) y += jawDrop * (1 - distance * distance) * smooth(CHIN.top, CHIN.top + 12, y0);
      }
      // Breathing lifts the shoulders and widens the chest a little; the hem stays.
      const chest = smooth(640, 300, y0);
      y -= breath * 3.2 * chest;
      x += (x0 - centerX) * 0.006 * breath * chest * smooth(250, 330, y0) * (1 - smooth(330, 640, y0));
      // The body sways a little around the feet.
      const bx = x - centerX;
      const by = y - FEET_Y;
      x = centerX + bx * cosBody - by * sinBody + shift * smooth(FEET_Y, 300, y0);
      y = FEET_Y + bx * sinBody + by * cosBody;
      positions[k] = ((x - view.x) / view.w) * 2 - 1;
      positions[k + 1] = 1 - ((y - view.y) / view.h) * 2;
    }
  }

  render(pose, delta) {
    if (!this.ready || this.width === 0) return;
    const gl = this.gl;
    this.moveMouth(pose, delta);
    if (this.paintFace(pose)) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.face);
    this.deform(pose, delta);
    gl.viewport(0, 0, this.width, this.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.positions);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
  }
}
