// The 2D avatar of the debug view: one illustration deformed on a mesh (in the manner of Live2D),
// with eye and mouth parts swapped in. It takes the same pose that drives the VRM model.
//
// The parts in avatar2d/ are cut from the illustration by scripts/avatar2d/build_assets.py:
// base.png is the whole figure, the others are patches that replace the eyes or the mouth.

const PARTS = ["base", "blink", "happy", "a", "i", "u", "e", "o"];
// Mouth patches in the order of the pose's vowels: aa ih ou ee oh.
const MOUTHS = ["a", "i", "u", "e", "o"];
const GRID_X = 28;
const GRID_Y = 38;
// Places in the illustration, in its pixels.
const NECK = { x: 448, y: 236 };
const FACE = { x: 447, y: 168, rx: 150, ry: 165 };
const FEET_Y = 1175;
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
    this.hair = 0;
    this.hairSpeed = 0;
    this.faceKey = "";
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

  /** Eyes and mouth for this pose, painted over the base illustration. */
  paintFace(pose) {
    const happy = pose.surprise > 0.5 ? 0 : smooth(0.55, 0.9, pose.smile);
    const blink = Math.max(pose.blinkLeft, pose.blinkRight) * (1 - happy);
    const total = pose.vowels.reduce((a, b) => a + b, 0) || 1;
    const open = Math.min(1, pose.open * 1.25);
    const weights = pose.vowels.map((value) => (open * value) / total);
    // The canvas is uploaded as a texture only when what it shows has changed.
    const key = [blink, happy, ...weights].map((value) => Math.round(value * 40)).join(",");
    if (key === this.faceKey) return false;
    this.faceKey = key;

    const context = this.faceContext;
    const { parts, width, height } = this.meta;
    context.globalAlpha = 1;
    context.clearRect(0, 0, width, height);
    context.drawImage(this.images.base, 0, 0);
    const put = (name, alpha) => {
      if (alpha <= 0.004) return;
      context.globalAlpha = Math.min(1, alpha);
      context.drawImage(this.images[name], parts[name].x, parts[name].y);
    };
    put("blink", blink);
    put("happy", happy);
    // Each mouth covers the ones painted before it, so its alpha is its share of what is still
    // visible below it. The result is the weighted mix of the shapes over the closed mouth.
    let rest = weights.reduce((a, b) => a + b, 0);
    for (const [index, name] of MOUTHS.entries()) {
      const below = 1 - (rest - weights[index]);
      put(name, below > 1e-6 ? weights[index] / below : 0);
      rest -= weights[index];
    }
    context.globalAlpha = 1;
    return true;
  }

  /** Moves the mesh: the head turns on the neck, the chest breathes, the body sways. */
  deform(pose, delta) {
    const view = this.frame();
    const roll = -pose.roll * 1.6;
    const yaw = pose.yaw * 190;
    const pitch = -pose.pitch * 150;
    const breath = 0.5 + pose.breath / 0.024;
    const bodyRoll = -pose.bodyRoll * 1.2;
    const shift = pose.x * 420 + pose.bodyYaw * 120;
    const lean = 1 + pose.z * 0.5;

    // The hair tips follow the head with a spring, so they swing behind its movement.
    const target = roll * 57.3 + yaw * 0.25;
    this.hairSpeed += ((target - this.hair) * 90 - this.hairSpeed * 9) * Math.min(delta, 0.05);
    this.hair += this.hairSpeed * Math.min(delta, 0.05);
    const swing = Math.max(-4, Math.min(4, (this.hair - target) * 1.8));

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
      const head = 1 - smooth(212, 268, y0);
      if (head > 0) {
        const dx = x0 - NECK.x;
        const dy = y0 - NECK.y;
        // Turning left or right moves the middle of the face further than its outline.
        const distance = Math.hypot((x0 - FACE.x) / FACE.rx, (y0 - FACE.y) / FACE.ry);
        const dome = distance < 1 ? 1 - distance * distance : 0;
        x += head * (dx * cosHead - dy * sinHead - dx + yaw * (0.35 + 0.95 * dome));
        y += head * (dx * sinHead + dy * cosHead - dy + pitch * (0.25 + 0.75 * dome));
        const side = Math.abs(dx);
        x += swing * smooth(175, 245, y0) * smooth(40, 95, side) * (1 - smooth(120, 160, side));
      }
      // Breathing lifts the shoulders and widens the chest a little; the hem stays.
      const chest = smooth(640, 300, y0);
      y -= breath * 3.2 * chest;
      x += (x0 - centerX) * 0.006 * breath * chest * smooth(250, 330, y0) * (1 - smooth(330, 640, y0));
      // The body sways around the feet, and leans in slightly while talking.
      const bx = (x - centerX) * lean;
      const by = (y - FEET_Y) * lean;
      x = centerX + bx * cosBody - by * sinBody + shift * smooth(FEET_Y, 300, y0);
      y = FEET_Y + bx * sinBody + by * cosBody + (lean - 1) * (FEET_Y - NECK.y);
      positions[k] = ((x - view.x) / view.w) * 2 - 1;
      positions[k + 1] = 1 - ((y - view.y) / view.h) * 2;
    }
  }

  render(pose, delta) {
    if (!this.ready || this.width === 0) return;
    const gl = this.gl;
    if (this.paintFace(pose)) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.face);
    this.deform(pose, delta);
    gl.viewport(0, 0, this.width, this.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.positions);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
  }
}
