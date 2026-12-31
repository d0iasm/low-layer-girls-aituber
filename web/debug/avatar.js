// The avatar panel of the debug view: shows a VRM model and moves it with the AI's speech.
//
// Loading, framing, the face/eye/hair drivers and the smoothing constants are ported from
// memelium (https://github.com/hikalium/memelium, MIT License, Copyright (c) 2026 hikalium).
// memelium drives the pose from a camera and a microphone; here it comes from the bot, which
// reports the mouth shape of the audio it is playing, plus motion generated on this page.
import {
  Box3,
  DirectionalLight,
  Euler,
  HemisphereLight,
  LoadingManager,
  Mesh,
  OrthographicCamera,
  Quaternion,
  Scene,
  Texture,
  Vector3,
  WebGLRenderer,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { Avatar2DView } from "./avatar2d.js";
import { createSpeechBubble } from "./speechBubble.js";
import { createAvatarZoom } from "./avatarZoom.js";
import { createAsmStream } from "./asmStream.js";
import { createGesturePlanner } from "./gesture.js";
import {
  VRMExpression,
  VRMExpressionMorphTargetBind,
  VRMLoaderPlugin,
  VRMSpringBoneJoint,
  VRMSpringBoneManager,
  VRMUtils,
} from "@pixiv/three-vrm";

const FRAME_INTERVAL_MS = 1000 / 30;
const VOWELS = ["aa", "ih", "ou", "ee", "oh"];
const DELAY_KEY = "noa-debug-avatar-delay-ms";
const KIND_KEY = "noa-debug-avatar-kind";
// Discord plays the voice a little after the bot sends it; the mouth waits this long to match.
const DEFAULT_DELAY_MS = 150;
const MODEL_POLL_MS = 10_000;
// A mouth value drives the avatar until the next one replaces it. Only a long silence from the
// bot while the mouth is open counts as a stall. (A short limit would make the mouth flap between
// the value and closed whenever updates arrive late: the tremor memelium fixed in 88b3f90.)
const MOUTH_STALLED_MS = 1000;

// Where the mouth is on a head, as fractions of the height from the head bone to the crown.
const MOUTH_HEIGHT = 0.135;
const MOUTH_DEPTH = 0.42;

const mix = (a, b, t) => a + (b - a) * t;
const clamp = (x, limit = 1) => Math.max(-limit, Math.min(limit, x));
const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------------------------
// Model loading

// Reject URI references before GLTFLoader can start a network request. The embedded buffer views
// of a binary VRM become temporary blob URLs at runtime.
function checkContainer(data) {
  const view = new DataView(data);
  if (
    data.byteLength < 20 ||
    view.getUint32(0, true) !== 0x46546c67 ||
    view.getUint32(4, true) !== 2 ||
    view.getUint32(8, true) !== data.byteLength ||
    view.getUint32(16, true) !== 0x4e4f534a
  ) {
    throw new Error("VRMのファイル形式を確認してください。");
  }
  const json = new Uint8Array(data, 20, view.getUint32(12, true));
  const document = JSON.parse(new TextDecoder().decode(json), (key, value) => {
    if (key === "uri" && (typeof value !== "string" || !value.startsWith("data:"))) {
      throw new Error("外部ファイルを参照するVRMは読み込めません。");
    }
    return value;
  });
  if (!document?.extensions?.VRM && !document?.extensions?.VRMC_vrm) {
    throw new Error("VRMの情報が見つかりません。");
  }
}

function createLoader() {
  const manager = new LoadingManager();
  manager.setURLModifier((url) => {
    if (url.startsWith("blob:") || url.startsWith("data:")) return url;
    throw new Error("VRMからの外部読み込みを中止しました。");
  });
  return new GLTFLoader(manager).register((parser) => new VRMLoaderPlugin(parser));
}

function preparePortrait(vrm) {
  VRMUtils.rotateVRM0(vrm);
  const rig = vrm.humanoid;
  for (const side of ["left", "right"]) {
    const arm = rig.getNormalizedBoneNode(`${side}UpperArm`);
    const elbow = rig.getNormalizedBoneNode(`${side}LowerArm`);
    if (!arm || !elbow) throw new Error("VRMの腕のボーンが見つかりません。");
    // The local X direction of the arm differs between VRM 0 and 1.
    arm.rotation.z = -Math.sign(elbow.position.x) * 1.35;
  }
  vrm.update(0);
  vrm.scene.updateMatrixWorld(true);
  vrm.springBoneManager?.reset();
  const head = rig.getRawBoneNode("head")?.getWorldPosition(new Vector3());
  const left = rig.getRawBoneNode("leftUpperArm")?.getWorldPosition(new Vector3());
  const right = rig.getRawBoneNode("rightUpperArm")?.getWorldPosition(new Vector3());
  if (!head || !left || !right) throw new Error("VRMの頭または肩の位置が取得できません。");
  const shoulders = left.clone().lerp(right, 0.5);
  const crown = new Box3().setFromObject(vrm.scene, true).max.y;
  const span = Math.max(crown - shoulders.y, left.distanceTo(right), 0.01);
  const leftEye = rig.getRawBoneNode("leftEye")?.getWorldPosition(new Vector3());
  const rightEye = rig.getRawBoneNode("rightEye")?.getWorldPosition(new Vector3());
  const eyeDistance = leftEye && rightEye ? leftEye.distanceTo(rightEye) : 0;
  return {
    center: new Vector3(head.x, crown - span * 0.51, head.z),
    height: span * 1.16,
    headWidth: eyeDistance > 0 ? eyeDistance * 3 : span * 0.46,
    origin: vrm.scene.position.clone(),
    // A little below the collarbone, where the speech bubble goes.
    chest: new Vector3(head.x, shoulders.y - span * 0.13, head.z),
    // The mouth as a point that moves with the head bone: on the front of the face, a little
    // above the base of the skull. Used by effects that come out of the mouth.
    mouth: rig
      .getRawBoneNode("head")
      .worldToLocal(new Vector3(head.x, head.y + (crown - head.y) * MOUTH_HEIGHT, head.z + (crown - head.y) * MOUTH_DEPTH)),
  };
}

function release(root) {
  root.removeFromParent();
  // Texture.dispose releases GPU storage. GLTFLoader's decoded bitmaps also own CPU memory and
  // can be shared by several materials of this avatar.
  const images = new Set();
  root.traverse((node) => {
    if (!(node instanceof Mesh) || typeof ImageBitmap === "undefined") return;
    for (const material of [node.material].flat()) {
      for (const value of Object.values(material)) {
        if (value instanceof Texture && value.image instanceof ImageBitmap) images.add(value.image);
      }
    }
  });
  VRMUtils.deepDispose(root);
  for (const image of images) image.close();
}

// ---------------------------------------------------------------------------------------------
// Drivers: pose -> model

// The VRoid Joy and Surprised presets open the lips even with every vowel at zero. Use the
// closed smile and independent eye and brow targets when the complete set exists on the face
// mesh. Other models keep their presets.
const VROID_TARGETS = {
  browSmile: "Fcl_BRW_Joy",
  browSurprise: "Fcl_BRW_Surprised",
  left: "Fcl_EYE_Joy_L",
  right: "Fcl_EYE_Joy_R",
  eyesWide: "Fcl_EYE_Surprised",
  corners: "Fcl_MTH_Fun",
};

function splitFace(manager) {
  const binds = manager.getExpression("happy")?.binds;
  if (!binds || binds.length !== 1 || !(binds[0] instanceof VRMExpressionMorphTargetBind)) return;
  const { primitives } = binds[0];
  const parts = {};
  for (const [key, name] of Object.entries(VROID_TARGETS)) {
    const index = primitives[0]?.morphTargetDictionary?.[name];
    if (
      index === undefined ||
      manager.getExpression(name) ||
      !primitives.every(
        (mesh) =>
          mesh.morphTargetDictionary?.[name] === index &&
          mesh.morphTargetInfluences?.[index] !== undefined,
      )
    ) {
      return;
    }
    const part = new VRMExpression(name);
    part.addBind(new VRMExpressionMorphTargetBind({ primitives, index, weight: 1 }));
    parts[key] = part;
  }
  for (const part of Object.values(parts)) manager.registerExpression(part);
  return parts;
}

function createFaceDriver(manager) {
  if (!manager) return;
  const separateBlink = manager.getExpression("blinkLeft") && manager.getExpression("blinkRight");
  const parts = separateBlink && splitFace(manager);
  const surprised = manager.getExpression("surprised") ? "surprised" : "Surprised";
  return (pose) => {
    const { blinkLeft, blinkRight, open, smile, surprise } = pose;
    const blink = Math.max(blinkLeft, blinkRight);
    if (separateBlink) {
      manager.setValue("blinkLeft", blinkLeft);
      manager.setValue("blinkRight", blinkRight);
    } else {
      manager.setValue("blink", (blinkLeft + blinkRight) / 2);
    }
    if (parts) {
      // Leave each closing eyelid to its own blink. The wide-eye target affects both sides, so
      // suppress it whenever either eye closes.
      const joy = smile * (1 - surprise);
      parts.browSmile.weight = joy;
      parts.browSurprise.weight = surprise;
      parts.left.weight = joy * (1 - blinkLeft) * 0.35;
      parts.right.weight = joy * (1 - blinkRight) * 0.35;
      parts.eyesWide.weight = surprise * (1 - blink);
      parts.corners.weight = joy * (1 - open);
    } else {
      const room = 1 - Math.max(blink, open) * 0.8;
      manager.setValue("happy", smile * room);
      manager.setValue(surprised, surprise * room);
    }
    for (const [index, name] of VOWELS.entries()) manager.setValue(name, open * pose.vowels[index]);
  };
}

function createEyeDriver(vrm) {
  const left = vrm.humanoid.getNormalizedBoneNode("leftEye");
  const right = vrm.humanoid.getNormalizedBoneNode("rightEye");
  if (!left || !right) return;
  // LookAt also writes normalized and raw eye bones after humanoid.update(). Disable target
  // tracking and consume pending angles before posing.
  if (vrm.lookAt) {
    vrm.lookAt.autoUpdate = false;
    vrm.lookAt.reset();
  }
  // The viewer looks down -Z. A positive Y rotation points the eyes right. rotateVRM0 reverses
  // the local X axis, so only pitch changes sign.
  const pitch = ((vrm.meta.metaVersion === "0" ? 5 : -5) * Math.PI) / 180;
  return ({ gazeX, gazeY }) => {
    vrm.lookAt?.update(0);
    left.rotation.set(clamp(gazeY) * pitch, (clamp(gazeX) * 7 * Math.PI) / 180, 0, "YXZ");
    right.quaternion.copy(left.quaternion);
  };
}

function isHair(bone, head) {
  // Only take over named hair chains attached to the head. Leave accessories, clothing and
  // unrecognized spring rigs under the model's normal control.
  for (let node = bone; node !== head; node = node.parent) {
    if (!node || !/^(?:J_Sec_)?Hair(?:\d|_|\b)/i.test(node.name)) return false;
  }
  return bone !== head;
}

function createHair(vrm) {
  const original = vrm.springBoneManager;
  const head = vrm.humanoid.getRawBoneNode("head");
  if (!original || !head) return;
  const hair = [...original.joints].filter((joint) => isHair(joint.bone, head));
  const strands = hair.filter((joint) =>
    joint.child ? isHair(joint.child, head) : joint.bone.parent === head,
  );
  if (!strands.length) return;
  // A VRoid rig shares a center with the clothes. Moving the avatar also moves that center,
  // canceling translation inertia. Reuse the native solver and colliders with a world-space
  // center for hair alone.
  const springs = new VRMSpringBoneManager();
  for (const joint of hair) {
    if (!joint.child || strands.includes(joint)) original.deleteJoint(joint);
  }
  const segments = strands.map(({ bone, child, settings, colliderGroups }) => {
    springs.addJoint(
      new VRMSpringBoneJoint(
        bone,
        child,
        {
          ...settings,
          stiffness: Math.max(0.85, settings.stiffness),
          dragForce: Math.max(0.55, settings.dragForce),
        },
        colliderGroups,
      ),
    );
    return { bone, rest: bone.quaternion.clone() };
  });
  springs.setInitState();
  let active = false;
  return {
    update(delta) {
      // Start at the current pose after loading. No stale velocity should reach the first frame.
      if (!active) {
        springs.reset();
        active = true;
        return;
      }
      if (delta <= 0) return;
      springs.update(Math.min(delta, 0.1));
      for (const { bone, rest } of segments) {
        // A jump can move the root farther than the length of a segment in one frame. Bound
        // this visual deflection.
        const angle = rest.angleTo(bone.quaternion);
        const limit = Math.PI / 18;
        if (angle > limit) {
          bone.quaternion.slerp(rest, 1 - limit / angle);
          bone.updateMatrix();
        }
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// View

class AvatarView {
  constructor(canvas) {
    this.renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
    this.renderer.setClearColor(0, 0);
    this.scene = new Scene();
    this.camera = new OrthographicCamera();
    const key = new DirectionalLight(0xffffff, 1.7);
    key.position.set(1, 2, 3);
    this.scene.add(key, new HemisphereLight(0xffffff, 0xffeeee, 1.6));
    this.portrait = { center: new Vector3(), height: 1, headWidth: 1, origin: new Vector3() };
    this.angles = new Euler(0, 0, 0, "YXZ");
    this.rotation = new Quaternion();
    this.mouthPoint = new Vector3();
    this.generation = 0;
    this.aspect = 1;
    this.width = 0;
    this.height = 0;
  }

  async load(data) {
    const version = ++this.generation;
    checkContainer(data);
    const result = await createLoader().parseAsync(data, "");
    const avatar = result.userData.vrm;
    let parts;
    try {
      if (version !== this.generation) throw new DOMException("読み込みを中止しました。", "AbortError");
      if (!avatar) throw new Error("対応するVRMデータが見つかりません。");
      parts = {
        portrait: preparePortrait(avatar),
        face: createFaceDriver(avatar.expressionManager),
        eyes: createEyeDriver(avatar),
        hair: createHair(avatar),
      };
    } catch (error) {
      release(result.scene);
      throw error;
    }
    if (this.avatar) release(this.avatar.scene);
    Object.assign(this, parts);
    this.avatar = avatar;
    this.spine = avatar.humanoid.getNormalizedBoneNode("spine");
    this.chest =
      avatar.humanoid.getNormalizedBoneNode("upperChest") ??
      avatar.humanoid.getNormalizedBoneNode("chest");
    this.scene.add(avatar.scene);
    this.camera.zoom = 1;
    this.alignCamera();
    return avatar.meta?.name ?? avatar.meta?.title ?? "";
  }

  resize(width, height) {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
    this.aspect = width / height;
    this.alignCamera();
  }

  alignCamera() {
    const { center, height } = this.portrait;
    const camera = this.camera;
    // Fit the bust into the narrower side so that a tall or a wide panel both show the face.
    const half = height / 2 / Math.min(1, this.aspect);
    camera.top = half;
    camera.bottom = -half;
    camera.left = -half * this.aspect;
    camera.right = half * this.aspect;
    // A tall panel keeps the top of the head where it was and shows more of the body below.
    camera.position.set(center.x, center.y + height / 2 - half, center.z + 3 * height);
    camera.near = 0;
    camera.far = 6 * height;
    camera.updateProjectionMatrix();
  }

  /** Where the chest is in the view, as fractions of its width and height (for the speech bubble). */
  chestAnchor() {
    const { chest } = this.portrait;
    if (!this.avatar || !chest || this.width === 0) return null;
    const camera = this.camera;
    return {
      x: 0.5 + (chest.x - camera.position.x) / (camera.right - camera.left),
      y: 0.5 - (chest.y - camera.position.y) / (camera.top - camera.bottom),
    };
  }

  /** Where the mouth is in the view right now, as fractions of its width and height. */
  mouthAnchor() {
    const head = this.avatar?.humanoid.getRawBoneNode("head");
    if (!head || !this.portrait.mouth || this.width === 0) return null;
    const point = head.localToWorld(this.mouthPoint.copy(this.portrait.mouth)).project(this.camera);
    return { x: (point.x + 1) / 2, y: (1 - point.y) / 2 };
  }

  render(pose, delta) {
    const vrm = this.avatar;
    if (!vrm || this.width === 0) return;
    const { origin, height, headWidth } = this.portrait;
    vrm.scene.position.set(pose.x, pose.y, pose.z).multiplyScalar(headWidth).add(origin);
    // Weak perspective keeps the original orthographic crop at zero depth.
    const zoom = 1 / Math.max(0.5, 1 - (pose.z * headWidth) / (3 * height));
    if (this.camera.zoom !== zoom) {
      this.camera.zoom = zoom;
      this.camera.updateProjectionMatrix();
    }
    // rotateVRM0 flips local X and Z.
    const sign = vrm.meta.metaVersion === "0" ? -1 : 1;
    this.angles.set(sign * pose.pitch, pose.yaw, sign * pose.roll);
    this.rotation.setFromEuler(this.angles);
    const neck = vrm.humanoid.getNormalizedBoneNode("neck");
    const head = vrm.humanoid.getNormalizedBoneNode("head");
    neck?.quaternion.identity().slerp(this.rotation, 0.32);
    head?.quaternion.identity().slerp(this.rotation, neck ? 0.68 : 1);
    this.spine?.rotation.set(0, pose.bodyYaw, sign * pose.bodyRoll);
    this.chest?.rotation.set(sign * pose.breath, 0, 0);
    this.face?.(pose);
    this.eyes?.(pose);
    vrm.update(delta);
    this.hair?.update(delta);
    this.renderer.render(this.scene, this.camera);
  }
}

// ---------------------------------------------------------------------------------------------
// Motion: what the bot reports + what a person does without thinking

const closedMouth = () => ({ open: 0, vowels: [0.2, 0.2, 0.2, 0.2, 0.2] });

class Motion {
  constructor() {
    this.events = [];
    this.mouth = closedMouth();
    this.mouthAt = -Infinity;
    this.speaking = false;
    this.pose = {
      gazeX: 0, gazeY: 0, yaw: 0, pitch: 0, roll: 0, x: 0, y: 0, z: 0,
      blinkLeft: 0, blinkRight: 0, smile: 0, surprise: 0, open: 0, vowels: [1, 0, 0, 0, 0],
      bodyYaw: 0, bodyRoll: 0, breath: 0,
    };
    this.last = -Infinity;
    this.nextBlink = -Infinity;
    this.secondBlink = -Infinity;
    this.glance = { x: 0, y: 0, until: 0, next: 0 };
    this.talk = 0;
    this.energy = 0;
    // Random phases so that two open pages do not move in step.
    this.phase = Array.from({ length: 8 }, () => Math.random() * TAU);
  }

  /** Schedules something the bot reported; `at` is when it becomes audible. */
  push(event, at) {
    this.events.push({ ...event, at });
  }

  /** Forgets the reported state, such as when the connection to the bot is lost. */
  reset() {
    this.events.length = 0;
    this.mouth = closedMouth();
    this.speaking = false;
  }

  sample(now) {
    const dt = Math.min(250, Math.max(0, now - this.last));
    this.last = now;
    while (this.events.length && this.events[0].at <= now) {
      const event = this.events.shift();
      if (event.type === "speech") {
        this.speaking = event.speaking;
        if (!event.speaking) this.mouth = closedMouth();
      } else {
        this.mouth = { open: event.open, vowels: event.vowels };
        this.mouthAt = event.at;
      }
    }
    if (this.mouth.open > 0 && now - this.mouthAt > MOUTH_STALLED_MS) this.mouth = closedMouth();

    const gain = (tau) => 1 - Math.exp(-dt / tau);
    const old = this.pose;
    const t = now / 1000;
    const wave = (period, index) => Math.sin((t / period) * TAU + this.phase[index]);
    this.talk = mix(this.talk, this.speaking ? 1 : 0, gain(350));

    // Mouth, with memelium's attack and release.
    const open = mix(old.open, this.mouth.open, gain(this.mouth.open > old.open ? 30 : 60));
    const vowels = this.mouth.vowels.map((value, i) => mix(old.vowels[i], value, gain(28)));
    // Syllables that rise above the running level become small nods.
    this.energy = mix(this.energy, open, gain(400));
    const accent = Math.max(0, open - this.energy);

    // Blinks every 3 to 7 seconds, now and then twice in a row.
    if (now > this.nextBlink + 180) {
      if (this.secondBlink > now) {
        this.nextBlink = this.secondBlink;
        this.secondBlink = -Infinity;
      } else {
        this.nextBlink = now + 3000 + 4000 * Math.random();
        if (Math.random() < 0.15) this.secondBlink = this.nextBlink + 330;
      }
    }
    const blinkTarget = Math.max(0, 1 - Math.abs(now - this.nextBlink - 90) / 90);
    const blink = mix(old.blinkLeft, blinkTarget, gain(15));

    // The eyes rest on the viewer and wander off for a moment, less often while talking.
    const glance = this.glance;
    if (now >= glance.next) {
      glance.x = (Math.random() * 2 - 1) * 0.7;
      glance.y = (Math.random() * 2 - 1) * 0.35;
      glance.until = now + 500 + 1100 * Math.random();
      glance.next = glance.until + (this.speaking ? 5000 : 2500) + 5000 * Math.random();
    }
    const away = now < glance.until;
    const gazeX = mix(old.gazeX, away ? glance.x : 0, gain(45));
    const gazeY = mix(old.gazeY, away ? glance.y : 0, gain(45));

    // Slow drift of the head, livelier while talking, and the head follows the eyes a little.
    const lively = 1 + 0.6 * this.talk;
    const yaw = (0.035 * wave(11.3, 0) + 0.018 * wave(5.1, 1)) * lively + 0.09 * gazeX;
    const pitch =
      (0.02 * wave(7.7, 2) + 0.008 * wave(3.8, 3)) * lively - 0.04 * gazeY + 0.09 * accent;
    const roll = (0.016 * wave(9.4, 4) + 0.008 * wave(4.3, 5)) * lively;

    const pose = {
      gazeX,
      gazeY,
      yaw: mix(old.yaw, yaw, gain(120)),
      pitch: mix(old.pitch, pitch, gain(90)),
      roll: mix(old.roll, roll, gain(120)),
      x: 0.012 * wave(8.9, 6),
      y: 0,
      // Leans in slightly while talking.
      z: mix(old.z, 0.05 * this.talk, gain(400)),
      blinkLeft: blink,
      blinkRight: blink,
      smile: mix(old.smile, 0.12 + 0.18 * this.talk, gain(300)),
      surprise: 0,
      open,
      vowels,
      bodyYaw: 0.015 * wave(13.1, 7),
      bodyRoll: 0.008 * wave(8.9, 6),
      breath: 0.012 * Math.sin((t / 3.8) * TAU),
      // How much the AI is talking right now (0 to 1), for gestures.
      talk: this.talk,
    };
    this.pose = pose;
    return pose;
  }
}

// ---------------------------------------------------------------------------------------------
// Page wiring

const panel = document.getElementById("avatar-panel");
const stage = document.getElementById("avatar-stage");
const canvas = document.getElementById("avatar-canvas");
const messageEl = document.getElementById("avatar-message");
const speechEl = document.getElementById("avatar-speech");
const modelEl = document.getElementById("avatar-model");
const delayEl = document.getElementById("avatar-delay");
const delayOutEl = document.getElementById("avatar-delay-value");
const testEl = document.getElementById("avatar-test");
const kindEl = document.getElementById("avatar-kind");
const viewEl = document.getElementById("avatar-view");
const MAX_CANVAS_PIXELS = 3200;
const zoom = createAvatarZoom({
  stage,
  content: viewEl,
  ignore: "#avatar-tools",
  zoomIn: document.getElementById("avatar-zoom-in"),
  zoomOut: document.getElementById("avatar-zoom-out"),
  reset: document.getElementById("avatar-zoom-reset"),
  label: document.getElementById("avatar-zoom-value"),
});

// Each kind of avatar keeps its own message, and only the one on screen shows it.
const messages = { "2d": "", "3d": "" };
function showMessage(text, of = "3d") {
  messages[of] = text;
  messageEl.textContent = messages[kind];
  messageEl.hidden = messages[kind] === "";
}

// --- 2D (the illustration) or 3D (the VRM model). ?kind=2d or ?kind=3d chooses for one page,
// such as a capture in OBS; otherwise the choice made in the bar is remembered.
let kind = "2d";
{
  const asked = new URLSearchParams(location.search).get("kind");
  let saved = null;
  try { saved = localStorage.getItem(KIND_KEY); } catch {}
  for (const value of [saved, asked]) if (value === "2d" || value === "3d") kind = value;
}
let modelName = "";
function showModelName(text) {
  modelName = text;
  if (kind === "3d") modelEl.textContent = text;
}
function showKind() {
  document.body.dataset.avatarKind = kind;
  kindEl.value = kind;
  modelEl.textContent = kind === "2d" ? "イラスト" : modelName;
  showMessage(messages[kind], kind);
}
kindEl.addEventListener("change", () => {
  kind = kindEl.value === "3d" ? "3d" : "2d";
  try { localStorage.setItem(KIND_KEY, kind); } catch {}
  showKind();
});

let delayMs = DEFAULT_DELAY_MS;
try {
  const saved = Number(localStorage.getItem(DELAY_KEY) ?? NaN);
  if (Number.isFinite(saved) && saved >= 0 && saved <= 500) delayMs = saved;
} catch {}
function showDelay() {
  delayEl.value = String(delayMs);
  delayOutEl.textContent = `${delayMs} ms`;
}
delayEl.addEventListener("input", () => {
  delayMs = Number(delayEl.value);
  try { localStorage.setItem(DELAY_KEY, String(delayMs)); } catch {}
  showDelay();
});
showDelay();

const motion = new Motion();
let view;
try {
  view = new AvatarView(canvas);
} catch (error) {
  showMessage(`3D表示を開始できません（WebGL）: ${error?.message ?? error}`);
}
let view2d;
try {
  view2d = new Avatar2DView(document.getElementById("avatar-canvas-2d"));
  view2d.load().catch((error) => showMessage(`イラストを読み込めません: ${error?.message ?? error}`, "2d"));
} catch (error) {
  showMessage(`2D表示を開始できません（WebGL）: ${error?.message ?? error}`, "2d");
}
showKind();

// --- model: load it, and load it again when the file is replaced
let modelVersion = null;
let modelBusy = false;
async function refreshModel() {
  if (!view || modelBusy) return;
  modelBusy = true;
  try {
    const info = await (await fetch("api/avatar/info", { cache: "no-store" })).json();
    if (!info.available) {
      modelVersion = null;
      showModelName("モデルなし");
      if (!view.avatar) showMessage(`VRMファイルがありません（${info.expected.join(" または ")}）。`);
      return;
    }
    const version = `${info.file}:${info.version}`;
    if (version === modelVersion) return;
    if (!view.avatar) showMessage("モデルを読み込んでいます…");
    const response = await fetch("api/avatar/model", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const name = await view.load(await response.arrayBuffer());
    modelVersion = version;
    showModelName(`${info.preferred ? "" : "仮のモデル: "}${name || info.file}`);
    showMessage("");
  } catch (error) {
    if (error?.name !== "AbortError") {
      // Keep showing the model that already works when a replacement cannot be read.
      showMessage(view.avatar ? "" : `モデルを読み込めません: ${error?.message ?? error}`);
      if (view.avatar) showModelName(`${modelName.replace(/（.*$/, "")}（新しいファイルは読み込めませんでした）`);
      console.error(error);
    }
  } finally {
    modelBusy = false;
  }
}
if (view) {
  void refreshModel();
  setInterval(() => { if (!document.hidden) void refreshModel(); }, MODEL_POLL_MS);
}

// --- what the bot is doing
function showSpeech(state, text) {
  speechEl.dataset.state = state;
  speechEl.textContent = text;
}
let testing = false;
// The bubble follows the same delay as the mouth, so the words appear when they are heard.
const bubble = createSpeechBubble({
  element: document.getElementById("avatar-bubble"),
  textElement: document.getElementById("avatar-bubble-text"),
  toggle: document.getElementById("avatar-bubble-toggle"),
});
// The version of the page's files that this page was loaded with, as the bot first reports it.
// Gestures that go with the words, made as the voice reaches them (see gesture.js). A pose that
// was asked for by name keeps its arm.
const gestures = createGesturePlanner({
  make: (name, options) => view2d?.gesture(name, options),
  relax: () => view2d?.relax(),
});
let loadedVersion = null;
function connect() {
  const source = new EventSource("api/avatar/stream");
  // After the bot restarts or the page's files change, this page's scripts are old and may not
  // know the events the bot now sends (nothing would be shown). Load the new ones.
  source.addEventListener("version", (event) => {
    const { v } = JSON.parse(event.data);
    if (loadedVersion === null) loadedVersion = v;
    else if (v !== loadedVersion) location.reload();
  });
  source.addEventListener("speech", (event) => {
    if (testing) return;
    const { speaking, text } = JSON.parse(event.data);
    motion.push({ type: "speech", speaking }, performance.now() + delayMs);
    setTimeout(() => {
      if (testing) return;
      showSpeech(speaking ? "speaking" : "quiet", speaking ? "発話中" : "待機中");
      if (speaking) {
        bubble.start(text);
        gestures.start(text);
      } else {
        bubble.stop();
        gestures.stop();
      }
    }, delayMs);
  });
  // The lines pile up on the board also during the mouth test, so that none is lost.
  source.addEventListener("code", (event) => {
    const line = JSON.parse(event.data);
    setTimeout(() => asm.line(line, motion.pose.open), delayMs);
  });
  source.addEventListener("codeDone", (event) => {
    const done = JSON.parse(event.data);
    setTimeout(() => asm.done(done), delayMs + 400);
  });
  source.addEventListener("codeState", (event) => asm.restore(JSON.parse(event.data)));
  source.addEventListener("effects", (event) => asm.setState(JSON.parse(event.data)));
  source.addEventListener("caption", (event) => {
    if (testing) return;
    const { chars } = JSON.parse(event.data);
    setTimeout(() => {
      if (testing) return;
      bubble.progress(chars);
      gestures.progress(chars);
    }, delayMs);
  });
  source.addEventListener("pose", (event) => {
    if (testing) return;
    const { pose } = JSON.parse(event.data);
    // with the voice, like the mouth
    setTimeout(() => view2d?.setPose(pose), delayMs);
  });
  source.addEventListener("mouth", (event) => {
    if (testing) return;
    const { open, vowels } = JSON.parse(event.data);
    motion.push({ type: "mouth", open, vowels }, performance.now() + delayMs);
  });
  source.onerror = () => {
    // EventSource reconnects by itself; until then nothing is known about the voice.
    if (!testing) {
      motion.reset();
      bubble.reset();
      gestures.stop();
    }
    showSpeech("closed", "切断");
  };
}
connect();

// --- a mouth test that needs no speech from the bot: あ い う え お
const TEST_LINES = ["push rbp", "mov rbp, rsp", "xor eax, eax", "pop rbp", "ret"];
testEl.addEventListener("click", () => {
  if (testing) return;
  testing = true;
  motion.reset();
  showSpeech("speaking", "口のテスト");
  const start = performance.now() + 100;
  const order = [0, 1, 2, 3, 4];
  const syllableMs = 420;
  motion.push({ type: "speech", speaking: true }, start);
  const sample = "あいうえお";
  setTimeout(() => bubble.start(sample), 100);
  order.forEach((vowel, index) => {
    setTimeout(() => bubble.progress(index + 1), 100 + index * syllableMs);
    setTimeout(() => asm.emit(TEST_LINES[index]), 180 + index * syllableMs);
    for (let ms = 0; ms < syllableMs; ms += 20) {
      const envelope = ms < 300 ? Math.min(1, ms / 60) * (0.75 + 0.25 * Math.cos(ms / 50)) : 0;
      motion.push(
        { type: "mouth", open: envelope, vowels: VOWELS.map((_, i) => (i === vowel ? 1 : 0)) },
        start + index * syllableMs + ms,
      );
    }
  });
  const end = start + order.length * syllableMs;
  motion.push({ type: "speech", speaking: false }, end);
  setTimeout(() => {
    testing = false;
    bubble.stop();
    showSpeech("quiet", "待機中");
  }, end - performance.now() + 50);
});

// --- drawing
if (view || view2d) {
  const fit = () => {
    // The canvases follow the zoomed element, so a magnified avatar is drawn with more pixels, up
    // to a limit that keeps a large zoom from costing too much.
    const ratio = Math.min(
      Math.min(2, window.devicePixelRatio || 1),
      MAX_CANVAS_PIXELS / Math.max(1, viewEl.clientWidth, viewEl.clientHeight),
    );
    const width = Math.round(viewEl.clientWidth * ratio);
    const height = Math.round(viewEl.clientHeight * ratio);
    view?.resize(width, height);
    view2d?.resize(width, height);
  };
  new ResizeObserver(fit).observe(viewEl);
  fit();
  let previous = performance.now();
  let next = previous;
  const draw = (now) => {
    requestAnimationFrame(draw);
    if (now + 0.5 < next) return;
    next += FRAME_INTERVAL_MS;
    if (next <= now) next = now + FRAME_INTERVAL_MS;
    const delta = Math.min(0.1, (now - previous) / 1000);
    previous = now;
    // Keep the motion state current even while the panel is hidden, so it never jumps.
    const pose = motion.sample(now);
    gestures.voice(pose.open, delta);
    if (!panel.hidden && stage.clientWidth > 0) {
      const shown = kind === "2d" ? view2d : view;
      shown?.render(pose, delta);
      // The bubble sits on the chest of whichever avatar is shown, in the zoomed element, so it
      // stays there through zooming and dragging. The resting place, not the sway, to stay readable.
      bubble.place(shown?.chestAnchor?.() ?? null, stage);
      asm.place(shown?.mouthAnchor?.() ?? null);
    }
  };
  requestAnimationFrame(draw);
}

// For checks from the browser console and automated tests.
// --- assembly code streaming out of the mouth while speaking
const asm = createAsmStream({
  layer: document.getElementById("avatar-asm"),
  board: document.getElementById("avatar-code"),
  select: document.getElementById("avatar-code-lang"),
  toggle: document.getElementById("avatar-asm-toggle"),
});

// --- full screen: the panel alone on the whole screen, with its controls. Esc or the button returns.
const maximizeEl = document.getElementById("avatar-maximize");
function toggleMaximize() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void panel.requestFullscreen?.().catch(() => {});
}
maximizeEl.addEventListener("click", toggleMaximize);
document.addEventListener("fullscreenchange", () => {
  const on = document.fullscreenElement === panel;
  maximizeEl.textContent = on ? "全画面を終了" : "全画面";
  maximizeEl.setAttribute("aria-pressed", String(on));
});
if (!panel.requestFullscreen) maximizeEl.hidden = true;

window.noaAvatar = { motion, view, view2d, zoom, bubble, asm, gestures };
