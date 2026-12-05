// House viewer - builds the whole model from ../plan/plan.json
// three.js is vendored in ./vendor (import map in index.html), so no build step and no network are needed.
//
// Coordinates: plan x -> three x, plan y (down the page) -> three z, height -> three y. Units: metres.
// Everything that is NOT written in plan.json is listed in ASSUME below and shown in the "Checks" panel.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { initNotes } from './notes.js?v=23';

const $ = (id) => document.getElementById(id);
const statusEl = $('status');

function fail(html) {
  statusEl.className = 'error';
  statusEl.innerHTML = '<div>' + html + '</div>';
}

// ---------------------------------------------------------------------------------------------
// Values that plan.json does not contain (assumptions - flagged in the HUD, never hidden)
// ---------------------------------------------------------------------------------------------
const ASSUME = {
  wallH: 2.7,        // storey height (plan.json has sills/heads only)
  parapetH: 1.1,     // balcony north wall W04 drawn as a parapet
  roofT: 0.25,       // roof slab thickness
  roofOver: 0.3,     // roof overhang beyond the outer wall faces
  ceilT: 0.02,       // ceiling board thickness
  frame: 0.05,       // window / door frame width
};
const FLOOR = 0.012;               // finished floor level
const FOUND_TOP = 0.004;           // concrete base slab top (below every floor finish)
const H = ASSUME.wallH;
const BELOW = -0.02;               // wall bottoms sink slightly into the floor slab

// ---------------------------------------------------------------------------------------------
// Renderer, scene, camera
// ---------------------------------------------------------------------------------------------
const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  logarithmicDepthBuffer: true,      // no z-fighting at any distance
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;   // filtered; softness comes from light.shadow.radius
renderer.shadowMap.autoUpdate = false;          // static scene: refreshed only when something changes
const maxAniso = renderer.capabilities.getMaxAnisotropy();

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 1000);
camera.position.set(-2.5, 13, 14.5);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 0.05;
controls.maxDistance = 70;
controls.maxPolarAngle = Math.PI * 0.497;
controls.zoomToCursor = true;            // wheel moves toward the point under the cursor (target moves with it)
controls.screenSpacePanning = true;      // right-drag / two-finger pan slides parallel to the screen
controls.panSpeed = 1.2;
controls.target.set(6, 0.4, 4);

// Free movement: WASD / arrow keys walk, Q / E go down / up, Shift = fast. Camera and orbit target move together,
// so the view direction is kept and you can keep orbiting / looking around from the new spot.
const keysDown = new Set();
const MOVE_KEYS = { w: 'f', arrowup: 'f', s: 'b', arrowdown: 'b', a: 'l', arrowleft: 'l', d: 'r', arrowright: 'r', e: 'u', q: 'd' };
function moveKey(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) && e.target.type !== 'checkbox' && e.target.type !== 'range') return null;
  return MOVE_KEYS[e.key.toLowerCase()] || null;
}
let fastMove = false;
window.addEventListener('keydown', (e) => { fastMove = e.shiftKey; const m = moveKey(e); if (m) { keysDown.add(m); cancelTween(); e.preventDefault(); } });
window.addEventListener('keyup', (e) => { fastMove = e.shiftKey; const m = moveKey(e); if (m) keysDown.delete(m); });
window.addEventListener('blur', () => { keysDown.clear(); fastMove = false; });
canvas.addEventListener('pointerdown', () => cancelTween());   // grabbing the view stops a running view transition
const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _mv = new THREE.Vector3();
// ---------------------------------------------------------------------------------------------
// POV walk mode: eye height, collides with walls / furniture / columns, passes through door and arch openings.
// Mouse: drag to look, WASD to walk (A/D strafe, Q/E turn, Shift runs). Phone: drag to look, on-screen stick to walk.
// ---------------------------------------------------------------------------------------------
const CLOSED_DOORS = [];                              // door openings that are drawn closed (they block walking)
const OBST = [];                                    // plan-space rectangles [x0, z0, x1, z1] that block walking
const WORLD = { minX: -Infinity, maxX: Infinity, minZ: -Infinity, maxZ: Infinity };
const EYE = 1.6, RADIUS = 0.2;
const pov = { on: false, x: 0, z: 0, yaw: 0, pitch: 0, saved: null };
const joy = { x: 0, y: 0 };
const _eul = new THREE.Euler(0, 0, 0, 'YXZ');

function povCollide(x, z) {
  for (let it = 0; it < 3; it++) {
    for (const o of OBST) {
      const cx = Math.max(o[0], Math.min(x, o[2])), cz = Math.max(o[1], Math.min(z, o[3]));
      let dx = x - cx, dz = z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= RADIUS * RADIUS) continue;
      if (d2 > 1e-10) { const d = Math.sqrt(d2), k = (RADIUS - d) / d; x += dx * k; z += dz * k; }
      else {                                          // centre is inside the rectangle: leave by the shortest way
        const l = x - o[0], r = o[2] - x, t = z - o[1], b = o[3] - z, m = Math.min(l, r, t, b);
        if (m === l) x = o[0] - RADIUS; else if (m === r) x = o[2] + RADIUS; else if (m === t) z = o[1] - RADIUS; else z = o[3] + RADIUS;
      }
    }
  }
  x = Math.max(WORLD.minX + RADIUS, Math.min(WORLD.maxX - RADIUS, x));
  z = Math.max(WORLD.minZ + RADIUS, Math.min(WORLD.maxZ - RADIUS, z));
  return [x, z];
}
function povApplyCamera() {
  camera.position.set(pov.x, EYE, pov.z);
  _eul.set(pov.pitch, pov.yaw, 0);
  camera.quaternion.setFromEuler(_eul);
}
function povMove(dt) {
  let mx = (keysDown.has('r') ? 1 : 0) - (keysDown.has('l') ? 1 : 0) + joy.x;
  let mz = (keysDown.has('f') ? 1 : 0) - (keysDown.has('b') ? 1 : 0) - joy.y;
  const turn = (keysDown.has('u') ? 1 : 0) - (keysDown.has('d') ? 1 : 0);
  if (turn) pov.yaw -= turn * 1.8 * dt;
  const len = Math.hypot(mx, mz);
  if (len > 1) { mx /= len; mz /= len; }
  if (len > 0.001) {
    const speed = (fastMove ? 3.2 : 1.6) * dt;
    const sy = Math.sin(pov.yaw), cy = Math.cos(pov.yaw);
    let dx = (mx * cy - mz * sy) * speed, dz = (-mx * sy - mz * cy) * speed;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.05));      // small steps: no tunnelling through thin walls
    dx /= steps; dz /= steps;
    for (let i = 0; i < steps; i++) [pov.x, pov.z] = povCollide(pov.x + dx, pov.z + dz);
  }
  povApplyCamera();
}
function povPlace(x, z, tx, tz, ty) {
  [pov.x, pov.z] = povCollide(x, z);
  pov.yaw = Math.atan2(-(tx - x), -(tz - z));
  pov.pitch = Math.max(-1.2, Math.min(1.2, Math.atan2(ty - EYE, Math.hypot(tx - x, tz - z))));
  povApplyCamera();
}
function setPov(on) {
  if (on === pov.on) return;
  cancelTween();
  if (on) {
    pov.saved = { pos: camera.position.clone(), tgt: controls.target.clone(), fov: camera.fov,
      roof: G.roof.visible, ceil: G.ceil.visible };
    pov.on = true;
    controls.enabled = false;
    camera.fov = 72; camera.updateProjectionMatrix();
    setVis('roof', true, 't-roof'); setVis('ceil', true, 't-ceil');
    const v = VIEWS[3];                                          // start in the living room, looking into it
    povPlace(v.pos[0], v.pos[2], v.tgt[0], v.tgt[2], v.tgt[1]);
  } else {
    pov.on = false;
    const s = pov.saved;
    controls.enabled = true;
    camera.fov = s.fov; camera.updateProjectionMatrix();
    camera.position.copy(s.pos); controls.target.copy(s.tgt);
    setVis('roof', s.roof, 't-roof'); setVis('ceil', s.ceil, 't-ceil');
    joy.x = joy.y = 0; keysDown.clear();
  }
  document.body.classList.toggle('pov', pov.on);
  $('pov-btn').textContent = pov.on ? 'Exit walk' : 'Walk (POV)';
  $('pov-btn').classList.toggle('on', pov.on);
  $('hint').textContent = pov.on ? HINT_POV : HINT_ORBIT;
}
const HINT_ORBIT = 'Drag: look/orbit · Right-drag: pan · Wheel: zoom · WASD / arrows: walk · Q/E: down/up · Shift: fast · 1-8: views · P: walk inside (POV)';
const HINT_POV = 'POV: drag to look · WASD walk (A/D sidestep) · Q/E turn · Shift run · 4-8 jump to a room · P or Esc: exit';

// look around by dragging the canvas (mouse or finger)
let lookPtr = null;
canvas.addEventListener('pointerdown', (e) => {
  if (!pov.on || lookPtr !== null) return;
  lookPtr = { id: e.pointerId, x: e.clientX, y: e.clientY };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!pov.on || !lookPtr || lookPtr.id !== e.pointerId) return;
  const k = e.pointerType === 'touch' ? 0.0055 : 0.0035;
  pov.yaw -= (e.clientX - lookPtr.x) * k;
  pov.pitch = Math.max(-1.3, Math.min(1.3, pov.pitch - (e.clientY - lookPtr.y) * k));
  lookPtr.x = e.clientX; lookPtr.y = e.clientY;
  povApplyCamera();
});
const lookEnd = (e) => { if (lookPtr && lookPtr.id === e.pointerId) lookPtr = null; };
canvas.addEventListener('pointerup', lookEnd);
canvas.addEventListener('pointercancel', lookEnd);

// on-screen stick (shown in POV mode on touch screens)
function setupStick() {
  const stick = $('stick'), knob = $('knob');
  let id = null;
  const set = (e) => {
    const r = stick.getBoundingClientRect(), R = r.width / 2;
    let dx = e.clientX - (r.left + R), dy = e.clientY - (r.top + R);
    const d = Math.hypot(dx, dy), m = Math.min(d, R * 0.7);
    if (d > 0) { dx = dx / d * m; dy = dy / d * m; }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    joy.x = dx / (R * 0.7); joy.y = dy / (R * 0.7);
  };
  stick.addEventListener('pointerdown', (e) => { id = e.pointerId; stick.setPointerCapture(id); set(e); e.preventDefault(); });
  stick.addEventListener('pointermove', (e) => { if (e.pointerId === id) set(e); });
  const end = (e) => { if (e.pointerId !== id) return; id = null; joy.x = joy.y = 0; knob.style.transform = ''; };
  stick.addEventListener('pointerup', end);
  stick.addEventListener('pointercancel', end);
}

function applyMovement(dt) {
  if (!keysDown.size) return;
  const speed = (fastMove ? 6 : 2) * dt;                   // m/s
  camera.getWorldDirection(_fwd); _fwd.y = 0;
  if (_fwd.lengthSq() < 1e-6) _fwd.set(0, 0, -1);          // looking straight down: use screen-up
  _fwd.normalize();
  _right.crossVectors(_fwd, camera.up).normalize();
  _mv.set(0, 0, 0);
  if (keysDown.has('f')) _mv.add(_fwd);
  if (keysDown.has('b')) _mv.sub(_fwd);
  if (keysDown.has('r')) _mv.add(_right);
  if (keysDown.has('l')) _mv.sub(_right);
  if (keysDown.has('u')) _mv.y += 1;
  if (keysDown.has('d')) _mv.y -= 1;
  if (_mv.lengthSq() === 0) return;
  _mv.normalize().multiplyScalar(speed);
  if (camera.position.y + _mv.y < 0.1) _mv.y = 0.1 - camera.position.y;   // stay above the ground
  camera.position.add(_mv);
  controls.target.add(_mv);
}

function refreshShadows() { renderer.shadowMap.needsUpdate = true; }

// ---------------------------------------------------------------------------------------------
// Sky gradient (also baked into an environment map so reflections / ambient match)
// ---------------------------------------------------------------------------------------------
const skyU = {
  sunDir: { value: new THREE.Vector3(0, 0.2, 1) },
  cTop: { value: new THREE.Color('#33508f') },
  cMid: { value: new THREE.Color('#e48f86') },
  cHorizon: { value: new THREE.Color('#ffc57d') },
  cGround: { value: new THREE.Color('#6d5a45') },
  sunColor: { value: new THREE.Color('#ffb15e') },
};
const skyMat = new THREE.ShaderMaterial({
  uniforms: skyU,
  side: THREE.BackSide,
  depthWrite: false,
  depthTest: false,
  fog: false,
  vertexShader: /* glsl */`
    varying vec3 vDir;
    void main() {
      vDir = position;
      // keep the dome centred on the camera: drop the translation of the model-view matrix
      mat4 vm = mat4(mat3(modelViewMatrix));
      gl_Position = projectionMatrix * vm * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */`
    uniform vec3 sunDir, cTop, cMid, cHorizon, cGround, sunColor;
    varying vec3 vDir;
    void main() {
      vec3 d = normalize(vDir);
      float h = d.y;
      vec3 col;
      if (h >= 0.0) {
        col = mix(cHorizon, cMid, smoothstep(0.0, 0.2, h));
        col = mix(col, cTop, smoothstep(0.14, 0.9, h));
      } else {
        col = mix(cHorizon * 0.8, cGround, smoothstep(0.0, -0.25, h));
      }
      float s = max(dot(d, normalize(sunDir)), 0.0);
      col += sunColor * (pow(s, 5.0) * 0.30 + pow(s, 48.0) * 0.70 + pow(s, 700.0) * 5.0);
      gl_FragColor = vec4(col, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
});
const skyGeo = new THREE.SphereGeometry(1, 48, 24);
const sky = new THREE.Mesh(skyGeo, skyMat);
sky.frustumCulled = false;
sky.renderOrder = -1000;
scene.add(sky);

const pmrem = new THREE.PMREMGenerator(renderer);
let envRT = null;
function bakeEnvironment() {
  const s = new THREE.Scene();
  const m = new THREE.Mesh(skyGeo, skyMat);
  m.frustumCulled = false;
  s.add(m);
  const rt = pmrem.fromScene(s, 0.02, 0.1, 100);
  if (envRT) envRT.dispose();
  envRT = rt;
  scene.environment = rt.texture;
  scene.environmentIntensity = 0.55;
}

// ---------------------------------------------------------------------------------------------
// Golden-hour sun with soft shadows
// ---------------------------------------------------------------------------------------------
const sun = new THREE.DirectionalLight(0xffc489, 3.4);
sun.castShadow = true;
const TOUCH_DEVICE = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
sun.shadow.mapSize.set(TOUCH_DEVICE ? 2048 : 4096, TOUCH_DEVICE ? 2048 : 4096);   // phones: half-size shadow map to keep frame rate up
sun.shadow.camera.left = -11;
sun.shadow.camera.right = 11;
sun.shadow.camera.top = 11;
sun.shadow.camera.bottom = -11;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 90;
sun.shadow.bias = -0.00015;
sun.shadow.normalBias = 0.02;
sun.shadow.radius = 5;
sun.shadow.blurSamples = 16;
const HOUSE_CENTRE = new THREE.Vector3(6.0, 0, 3.9);
sun.target.position.copy(HOUSE_CENTRE);
scene.add(sun, sun.target);

const sunLow = new THREE.Color('#ff9a45');
const sunHigh = new THREE.Color('#ffe2bd');
function setSun(azDeg, elDeg, rebake) {
  // azimuth: compass-style bearing measured on the plan (0 = up the page, 90 = right); this is a lighting
  // choice only - plan.json does not say which way the house faces.
  const az = THREE.MathUtils.degToRad(azDeg);
  const el = THREE.MathUtils.degToRad(elDeg);
  const dir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
  sun.position.copy(HOUSE_CENTRE).addScaledVector(dir, 45);
  sun.color.copy(sunLow).lerp(sunHigh, THREE.MathUtils.clamp((elDeg - 3) / 42, 0, 1));
  sun.intensity = 2.6 + elDeg * 0.035;
  skyU.sunDir.value.copy(dir);
  skyU.sunColor.value.copy(sun.color);
  $('o-az').textContent = Math.round(azDeg) + '°';
  $('o-el').textContent = Math.round(elDeg) + '°';
  refreshShadows();
  if (rebake) bakeEnvironment();
}

// ---------------------------------------------------------------------------------------------
// Procedural textures (all in world metres: texture.repeat = 1 / metres-per-tile)
// ---------------------------------------------------------------------------------------------
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mkTex(px, metres, draw) {
  const c = document.createElement('canvas');
  c.width = c.height = px;
  const ctx = c.getContext('2d');
  draw(ctx, px);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = maxAniso;
  t.repeat.set(1 / metres, 1 / metres);
  return t;
}

function texWood() {            // 2.4 m repeat, 15 cm boards, 1.2 m long, staggered joints
  return mkTex(1024, 2.4, (c, S) => {
    const R = rng(11), rows = 16, ph = S / rows, pl = S / 2;
    c.fillStyle = '#3a2412'; c.fillRect(0, 0, S, S);
    for (let r = 0; r < rows; r++) {
      const off = R() * pl;
      for (let k = 0; k < 2; k++) {
        const p = {
          hue: 24 + R() * 9, sat: 36 + R() * 16, lit: 40 + R() * 15,
          grains: Array.from({ length: 16 }, () => ({ y: R() * ph, w: 0.6 + R() * 1.5, a: 0.05 + R() * 0.08, dark: R() < 0.55, ph: R() * 6 })),
        };
        for (const shift of [0, -S]) {
          const x0 = off + k * pl + shift;
          c.fillStyle = `hsl(${p.hue} ${p.sat}% ${p.lit}%)`;
          c.fillRect(x0, r * ph, pl, ph);
          for (const g of p.grains) {
            c.strokeStyle = g.dark ? `rgba(70,35,12,${g.a})` : `rgba(255,228,190,${g.a})`;
            c.lineWidth = g.w;
            c.beginPath();
            const y = r * ph + g.y;
            c.moveTo(x0, y);
            for (let x = 0; x <= pl; x += pl / 8) c.lineTo(x0 + x, y + Math.sin(x * 0.02 + g.ph) * 1.6);
            c.stroke();
          }
          c.fillStyle = 'rgba(25,12,4,0.55)'; c.fillRect(x0, r * ph, 1.6, ph);
        }
      }
      c.fillStyle = 'rgba(25,12,4,0.5)'; c.fillRect(0, r * ph, S, 1.6);
    }
  });
}

function texTile(metres, n, palette, grout, seed) {
  return mkTex(512, metres, (c, S) => {
    const R = rng(seed), ts = S / n;
    c.fillStyle = grout; c.fillRect(0, 0, S, S);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const base = palette[Math.floor(R() * palette.length)];
      c.fillStyle = base; c.fillRect(i * ts, j * ts, ts, ts);
      const g = c.createLinearGradient(i * ts, j * ts, (i + 1) * ts, (j + 1) * ts);
      g.addColorStop(0, `rgba(255,255,255,${0.05 + R() * 0.08})`);
      g.addColorStop(1, `rgba(0,0,0,${0.03 + R() * 0.06})`);
      c.fillStyle = g; c.fillRect(i * ts, j * ts, ts, ts);
      for (let k = 0; k < 60; k++) {
        c.fillStyle = `rgba(${R() < 0.5 ? '0,0,0' : '255,255,255'},${R() * 0.05})`;
        c.fillRect(i * ts + R() * ts, j * ts + R() * ts, 1 + R() * 3, 1 + R() * 3);
      }
    }
    c.strokeStyle = grout; c.lineWidth = 5;
    for (let i = 0; i <= n; i++) {
      c.beginPath(); c.moveTo(i * ts, 0); c.lineTo(i * ts, S); c.stroke();
      c.beginPath(); c.moveTo(0, i * ts); c.lineTo(S, i * ts); c.stroke();
    }
  });
}

function texMarble() {          // 1.2 m slabs with veins
  return mkTex(1024, 1.2, (c, S) => {
    const R = rng(5);
    c.fillStyle = '#eee9e0'; c.fillRect(0, 0, S, S);
    for (let i = 0; i < 46; i++) {
      const x = R() * S, y = R() * S, r = 60 + R() * 200;
      const g = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = R() < 0.5 ? '170,160,148' : '255,252,246';
      g.addColorStop(0, `rgba(${tone},${0.10 + R() * 0.10})`);
      g.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = g; c.fillRect(0, 0, S, S);
    }
    const vein = (x, y, ang, len, w, a) => {
      c.strokeStyle = `rgba(110,102,92,${a})`; c.lineWidth = w; c.lineCap = 'round';
      c.beginPath(); c.moveTo(x, y);
      for (let i = 0; i < len; i++) {
        ang += (R() - 0.5) * 0.45; x += Math.cos(ang) * 7; y += Math.sin(ang) * 7;
        c.lineTo(x, y);
        if (R() < 0.025 && w > 0.8) vein(x, y, ang + (R() - 0.5) * 1.6, len * 0.35, w * 0.5, a * 0.8);
      }
      c.stroke();
    };
    for (let i = 0; i < 9; i++) vein(R() * S, R() * S, R() * 6.28, 70 + R() * 90, 0.8 + R() * 2.4, 0.18 + R() * 0.3);
    c.strokeStyle = 'rgba(150,144,134,0.8)'; c.lineWidth = 4; c.strokeRect(0, 0, S, S);
  });
}

function texStone() {           // 1.2 m repeat, flagstones 60 x 40 cm
  return mkTex(512, 1.2, (c, S) => {
    const R = rng(23), rows = 3, ph = S / rows, pw = S / 2;
    c.fillStyle = '#6c6962'; c.fillRect(0, 0, S, S);
    for (let r = 0; r < rows; r++) {
      const off = (r % 2) * pw * 0.5;
      for (let k = 0; k < 2; k++) {
        const l = 128 + Math.floor(R() * 40);
        const specks = Array.from({ length: 160 }, () => [R() * pw, R() * ph, 1 + R() * 3, R() < 0.5, R() * 0.12]);
        for (const shift of [0, -S]) {
          const x0 = off + k * pw + shift;
          c.fillStyle = `rgb(${l},${l - 3},${l - 10})`;
          c.fillRect(x0 + 2, r * ph + 2, pw - 4, ph - 4);
          for (const s of specks) {
            c.fillStyle = s[3] ? `rgba(0,0,0,${s[4]})` : `rgba(255,255,255,${s[4]})`;
            c.fillRect(x0 + s[0], r * ph + s[1], s[2], s[2]);
          }
        }
      }
    }
  });
}

function texPlaster() {         // 1.6 m repeat: soft trowel mottling and fine grain (used as colour and bump)
  return mkTex(512, 1.6, (c, S) => {
    const R = rng(77);
    c.fillStyle = '#f4f4f4'; c.fillRect(0, 0, S, S);
    for (let i = 0; i < 140; i++) {
      const x = R() * S, y = R() * S, r = 20 + R() * 90;
      for (const [dx, dy] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
        const g = c.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, r);
        const tone = R() < 0.5 ? '0,0,0' : '255,255,255';
        g.addColorStop(0, `rgba(${tone},${0.006 + R() * 0.008})`);
        g.addColorStop(1, `rgba(${tone},0)`);
        c.fillStyle = g; c.fillRect(0, 0, S, S);
      }
    }
    for (let i = 0; i < 9000; i++) {
      c.fillStyle = `rgba(${R() < 0.5 ? '0,0,0' : '255,255,255'},${R() * 0.035})`;
      c.fillRect(R() * S, R() * S, 1 + R() * 1.5, 1 + R() * 1.5);
    }
  });
}

function texContact() {         // soft rounded-rectangle shadow for the floor under furniture
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  x.fillStyle = '#000'; x.fillRect(0, 0, 128, 128);
  x.filter = 'blur(14px)';
  x.fillStyle = '#fff'; x.fillRect(26, 26, 76, 76);
  return new THREE.CanvasTexture(c);
}

// Corner shading on walls: darker where a wall meets the floor and the ceiling, like ambient occlusion in a room.
function addCornerShade(mat, floorY, ceilY) {
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vWY;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWY = (modelMatrix * vec4(transformed, 1.0)).y;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vWY;')
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        float cs = mix(0.5, 1.0, smoothstep(0.0, 0.42, vWY - ${floorY.toFixed(3)}))
                 * mix(0.62, 1.0, smoothstep(0.0, 0.32, ${ceilY.toFixed(3)} - vWY));
        reflectedLight.indirectDiffuse *= cs;
        reflectedLight.indirectSpecular *= cs;
        reflectedLight.directDiffuse *= mix(1.0, cs, 0.55);`);
  };
  mat.customProgramCacheKey = () => 'cornerShade';
}

function texGround() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, '#fff'); g.addColorStop(0.45, '#fff'); g.addColorStop(1, '#000');
  x.fillStyle = g; x.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}

// ---------------------------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------------------------
function std(color, rough = 0.6, metal = 0, extra = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
}
const lampMats = [];       // emissive materials switched with the lamp toggle
function lampMat(color = 0xfff0d0) {
  const m = new THREE.MeshStandardMaterial({ color: 0xf4ead8, roughness: 0.6, emissive: color, emissiveIntensity: 2.2 });
  lampMats.push(m);
  return m;
}

const M = {
  plaster: std(0xf3ede2, 0.95),
  outer: std(0xe4c79e, 0.95),
  ceiling: std(0xfaf7f1, 0.95),
  concrete: std(0xbdb8ae, 0.9),
  roofTop: std(0xd2cdc2, 0.85),
  roofEdge: std(0xd8d2c6, 0.9),
  column: std(0xd6d0c4, 0.9),
  ground: null,
  frameWin: std(0xf2f0ea, 0.45),
  frameDoor: std(0xe9e3d6, 0.55),
  alu: std(0x363a3e, 0.45, 0.7),
  doorLeaf: std(0xc29a68, 0.55),
  doorEntrance: std(0x4b3a2e, 0.5),
  steel: std(0xc9ced2, 0.32, 0.9),
  steelDark: std(0x4a4f55, 0.4, 0.8),
  black: std(0x1f2124, 0.5, 0.2),
  blackGlass: std(0x0d0e10, 0.12, 0.4),
  glass: new THREE.MeshStandardMaterial({
    color: 0xd4e6ee, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.2, depthWrite: false, envMapIntensity: 1.6,
  }),
  mirror: std(0xdde5e8, 0.03, 1.0),
  threshold: std(0xcfc8bc, 0.7),
  // furniture palette (Modern)
  oak: std(0xc9a06c, 0.55),
  oakDark: std(0x8a5f3a, 0.55),
  white: std(0xf1efea, 0.5),
  offwhite: std(0xe6e1d6, 0.7),
  fabricGrey: std(0xa9a49b, 0.95),
  fabricDark: std(0x4d5258, 0.95),
  fabricSand: std(0xcdb99a, 0.95),
  fabricTerra: std(0xb5694a, 0.95),
  fabricSage: std(0x8c9a82, 0.95),
  fabricNavy: std(0x2f3d54, 0.95),
  rugA: std(0xd9d0c0, 1.0),
  rugB: std(0x9aa4a6, 1.0),
  rugC: std(0xb88a6a, 1.0),
  slate: std(0x5c6166, 0.6),
  granite: std(0x2b2b2e, 0.25, 0.1),
  ceramic: std(0xf6f5f1, 0.18),
  pot: std(0xd9d2c6, 0.6),
  leaf: std(0x4d7a3d, 0.8),
  leaf2: std(0x6b9150, 0.8),
  water: std(0xcfe0e6, 0.1, 0.05),
  brass: std(0xc2a15c, 0.3, 0.9),
  skirt: std(0xf6f3ec, 0.45),
  curtainLiving: std(0xc7b79e, 0.98),
  curtainBed: std(0x9fa597, 0.98),
  sheer: std(0xf6f1e7, 0.9, 0, { transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide }),
  screen: std(0x07090d, 0.07, 0.6),
};
addCornerShade(M.plaster, FLOOR, H - 0.045);

const floorMat = {};
function buildTextures() {
  // surface relief: each map doubles as a bump map (board joints, grout lines and plaster grain catch the light)
  const relief = (m, s) => { m.bumpMap = m.map; m.bumpScale = s; return m; };
  const wood = std(0xffffff, 0.5); wood.map = texWood(); relief(wood, 1.2);
  const marble = std(0xffffff, 0.16); marble.map = texMarble(); relief(marble, 0.3);
  const stone = std(0xffffff, 0.9); stone.map = texStone(); relief(stone, 1.5);
  const tileKitchen = std(0xffffff, 0.3);
  tileKitchen.map = texTile(0.6, 2, ['#d8d3ca', '#d2cdc3', '#dcd7ce', '#cfcac0'], '#a9a59d', 31); relief(tileKitchen, 1.0);
  const tileBath = std(0xffffff, 0.22);
  tileBath.map = texTile(0.6, 2, ['#cfd9d8', '#c7d3d3', '#d6dfdd', '#c2cecd'], '#9eaaa9', 37); relief(tileBath, 1.0);
  const tileBalcony = std(0xffffff, 0.6);
  tileBalcony.map = texTile(0.6, 2, ['#b86d4d', '#ad6446', '#c07a58', '#a95f42'], '#7b6a5c', 41); relief(tileBalcony, 1.0);
  const plasterTex = texPlaster();
  for (const m of [M.plaster, M.ceiling, M.outer]) { m.map = plasterTex; m.bumpMap = plasterTex; m.bumpScale = 0.25; m.needsUpdate = true; }
  Object.assign(floorMat, { wood, marble, stone, tileKitchen, tileBath, tileBalcony });
  M.tileKitchen = tileKitchen;
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------------------------
function worldUV(geo, s = 1) {            // UVs in metres, from world position (geometry is baked in world space)
  const p = geo.attributes.position, n = geo.attributes.normal, uv = geo.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i));
    let u, v;
    if (ax > 0.5) { u = p.getZ(i); v = p.getY(i); }
    else if (ay > 0.5) { u = p.getX(i); v = p.getZ(i); }
    else { u = p.getX(i); v = p.getY(i); }
    uv.setXY(i, u * s, v * s);
  }
  uv.needsUpdate = true;
}

// axis-aligned box from a plan footprint [x0, y0, x1, y1] (plan coords) and a height range [y0, y1]
function box(parent, fp, yA, yB, mat, o = {}) {
  const xa = Math.min(fp[0], fp[2]), xb = Math.max(fp[0], fp[2]);
  const za = Math.min(fp[1], fp[3]), zb = Math.max(fp[1], fp[3]);
  const g = new THREE.BoxGeometry(xb - xa, yB - yA, zb - za);
  g.translate((xa + xb) / 2, (yA + yB) / 2, (za + zb) / 2);
  if (o.worldUV) worldUV(g, o.uvScale || 1);
  const m = new THREE.Mesh(g, mat);
  m.castShadow = o.cast !== false;
  m.receiveShadow = o.receive !== false;
  if (o.name) m.name = o.name;
  parent.add(m);
  return m;
}

// Rounded-box part for furniture, in the local frame of a group (front = +z). y is the bottom of the part.
function P(g, w, h, d, x, y, z, mat, r = 0.01) {
  const rr = Math.min(r, w / 2 - 0.0005, h / 2 - 0.0005, d / 2 - 0.0005);
  const geo = rr > 0.002 ? new RoundedBoxGeometry(w, h, d, 3, rr) : new THREE.BoxGeometry(w, h, d);
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y + h / 2, z);
  m.castShadow = true; m.receiveShadow = true;
  g.add(m);
  return m;
}
function Cy(g, rt, rb, h, x, y, z, mat, seg = 24, open = false) {   // cylinder, vertical axis
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg, 1, open), mat);
  m.position.set(x, y + h / 2, z);
  m.castShadow = true; m.receiveShadow = true;
  g.add(m);
  return m;
}
function Cz(g, r, depth, x, y, z, mat) {                           // cylinder, axis along z (front facing disc)
  const geo = new THREE.CylinderGeometry(r, r, depth, 32); geo.rotateX(Math.PI / 2);
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true; m.receiveShadow = true;
  g.add(m);
  return m;
}
function Sp(g, r, x, y, z, mat) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), mat);
  m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true;
  g.add(m);
  return m;
}

// ---------------------------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------------------------
const G = {                         // toggleable groups
  roof: new THREE.Group(), ceil: new THREE.Group(), furn: new THREE.Group(), lamps: new THREE.Group(),
  walls: new THREE.Group(), floors: new THREE.Group(), glass: new THREE.Group(), fixtures: new THREE.Group(),
};
const pointLights = [];
let furnCount = 0;
const stats = { wallPieces: 0, windows: 0, doors: 0, sliding: 0, arches: 0, floors: 0, ceilings: 0 };
const warnings = [];

function build(plan) {
  for (const k of Object.keys(G)) scene.add(G[k]);

  const rooms = plan.rooms;
  const roomRects = [];
  for (const r of rooms) {
    roomRects.push({ name: r.name, rect: r.rect });
    if (r.extra_rect) roomRects.push({ name: r.name, rect: r.extra_rect });
  }
  const roomAt = (x, z) => {
    for (const r of roomRects) if (x > r.rect[0] && x < r.rect[2] && z > r.rect[1] && z < r.rect[3]) return r.name;
    return null;
  };

  // -------- extents of the walls (for slab / roof sizes)
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const w of plan.walls) {
    if (w.kind === 'opening') continue;
    const t = w.thickness / 2;
    minX = Math.min(minX, w.start[0] - t, w.end[0] - t); maxX = Math.max(maxX, w.start[0] + t, w.end[0] + t);
    minZ = Math.min(minZ, w.start[1] - t, w.end[1] - t); maxZ = Math.max(maxZ, w.start[1] + t, w.end[1] + t);
  }

  // -------- ground + base slab
  const groundMat = new THREE.MeshStandardMaterial({ color: 0x8b8463, roughness: 1, transparent: true, alphaMap: texGround(), depthWrite: false });
  const ground = new THREE.Mesh(new THREE.CircleGeometry(140, 72), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(HOUSE_CENTRE.x, -0.1, HOUSE_CENTRE.z);
  ground.receiveShadow = true;
  ground.renderOrder = -10;
  scene.add(ground);

  box(G.floors, [minX - 0.15, minZ - 0.15, maxX + 0.15, maxZ + 0.15], -0.4, FOUND_TOP, M.concrete, { name: 'base slab' });

  // -------- floors (per room, procedural textures, stepped by a fraction of a millimetre when they overlap)
  const floorByType = (room) => {
    const t = room.floor;
    if (t === 'wood') return floorMat.wood;
    if (t === 'marble') return floorMat.marble;
    if (t === 'stone') return floorMat.stone;
    if (t === 'tile') {
      if (/bath/i.test(room.name)) return floorMat.tileBath;
      if (/balcon/i.test(room.name)) return floorMat.tileBalcony;
      return floorMat.tileKitchen;
    }
    return M.concrete;
  };
  const floorMeshes = {};
  const addFloor = (name, rect, mat, top, grow = 0) => {
    const m = box(G.floors, [rect[0] - grow, rect[1] - grow, rect[2] + grow, rect[3] + grow], FOUND_TOP - 0.001, top, mat,
      { worldUV: true, cast: false, name: 'floor ' + name });
    stats.floors++;
    return m;
  };
  for (const r of rooms) {
    floorMeshes[r.name] = addFloor(r.name, r.rect, floorByType(r), FLOOR);
    if (r.extra_rect) addFloor(r.name + ' (extra)', r.extra_rect, floorByType(r), FLOOR + 0.0005, 0.02);
  }
  for (const o of plan.outdoor) {
    const t = /balcon/i.test(o.name) ? floorMat.tileBalcony : floorByType({ floor: o.floor, name: o.name });
    floorMeshes[o.name] = addFloor(o.name, o.rect, t, FLOOR + 0.0002);
  }
  // Small floor patches that close gaps between the written room rectangles (viewer-only, flagged in Checks)
  const marble = floorMat.marble;
  addFloor('link living / dining strip', [3.835, 4.715, 3.955, 5.635], marble, FLOOR + 0.001);
  addFloor('link dining strip / entrance', [3.955, 5.635, 7.12, 5.815], marble, FLOOR + 0.0015);
  addFloor('link kitchen open side', [3.44, 5.635, 5.2, 5.755], floorMat.tileKitchen, FLOOR + 0.002);
  addFloor('link kitchen south wall', [-0.32, 7.865, 5.2, 7.87], floorMat.tileKitchen, FLOOR + 0.0025);   // 5 mm between the kitchen floor and the south wall (W16 centre line 7.995)

  // -------- walls
  const skip = new Set(['stub', 'bar', 'opening']);
  const isH = (w) => Math.abs(w.end[1] - w.start[1]) < Math.abs(w.end[0] - w.start[0]);
  const solid = plan.walls.filter((w) => !skip.has(w.kind));
  const ext = new Map(solid.map((w) => [w, [0, 0]]));
  const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.02;
  for (const w of solid) {              // close outside corners (horizontal wall runs on by half the other wall)
    if (!isH(w)) continue;
    for (const [e, P0] of [[0, w.start], [1, w.end]]) {
      for (const o of solid) {
        if (o === w || isH(o)) continue;
        if (near(P0, o.start) || near(P0, o.end)) ext.get(w)[e] = Math.max(ext.get(w)[e], o.thickness / 2 - 0.002);
      }
    }
  }
  const parapet = new Set(['W04']);
  const sideMat = (x, z) => (roomAt(x, z) ? M.plaster : M.outer);

  for (const w of plan.walls) {
    if (w.kind === 'opening') continue;                      // W13c: open side, nothing is built
    if (w.kind === 'bar') { buildBar(w); continue; }
    const horiz = isH(w);
    const t = w.thickness;
    const a0 = horiz ? w.start[0] : w.start[1];
    const a1 = horiz ? w.end[0] : w.end[1];
    const c = horiz ? w.start[1] : w.start[0];
    const [e0, e1] = ext.get(w) || [0, 0];
    const wallH = parapet.has(w.id) ? ASSUME.parapetH : H;
    const tieBreak = horiz ? 0.002 : 0;                     // stagger tops of crossing walls (hidden under the roof anyway)
    const top = wallH + tieBreak;

    const wb = (u0, u1, v0, v1, d0, d1, mat, o) =>
      horiz ? box(G.walls, [u0, c + d0, u1, c + d1], v0, v1, mat, o) : box(G.walls, [c + d0, u0, c + d1, u1], v0, v1, mat, o);

    const mats = (um) => {
      if (w.kind === 'stub') return M.tileKitchen;
      const p = M.plaster;
      if (horiz) return [p, p, p, p, sideMat(um, c + t / 2 + 0.15), sideMat(um, c - t / 2 - 0.15)];
      return [sideMat(c + t / 2 + 0.15, um), sideMat(c - t / 2 - 0.15, um), p, p, p, p];
    };
    const piece = (u0, u1, v0, v1) => {
      if (u1 - u0 < 0.001 || v1 - v0 < 0.001) return;
      wb(u0, u1, v0, v1, -t / 2, t / 2, mats((u0 + u1) / 2), { worldUV: true, uvScale: 1 });
      stats.wallPieces++;
    };

    const ops = (w.openings || []).map((o) => ({ ...o, u0: a0 + o.offset, u1: a0 + o.offset + o.width }))
      .sort((p, q) => p.u0 - q.u0);
    let cur = a0 - e0;
    for (const o of ops) {
      piece(cur, o.u0, BELOW, top);
      if (o.sill > 0) piece(o.u0, o.u1, BELOW, o.sill);              // sill piece
      if (o.head < wallH) piece(o.u0, o.u1, o.head, top);            // head piece
      cur = o.u1;
    }
    piece(cur, a1 + e1, BELOW, top);

    for (const o of ops) {
      const ctx = { w, wb, horiz, c, t, a0 };
      if (o.type === 'window') addWindow(ctx, o);
      else if (o.type === 'door') addDoor(ctx, o);
      else if (o.type === 'sliding_door') addSliding(ctx, o);
      else if (o.type === 'arch') addArch(ctx, o);
      else warnings.push(`Unknown opening type "${o.type}" in ${w.id} - not drawn`);
    }
  }

  // ---- openings
  function addWindow({ wb, t }, o) {
    stats.windows++;
    const fr = ASSUME.frame, dF = Math.min(t, 0.14) * 0.62;
    const { u0, u1 } = o, s = o.sill, h = o.head;
    wb(u0 - 0.01, u1 + 0.01, s - 0.01, s + fr, -dF / 2, dF / 2, M.frameWin);                 // bottom
    wb(u0 - 0.01, u1 + 0.01, h - fr, h + 0.01, -dF / 2 - 0.002, dF / 2 + 0.002, M.frameWin); // top
    wb(u0 - 0.01, u0 + fr, s + fr - 0.002, h - fr + 0.002, -dF / 2 + 0.001, dF / 2 - 0.001, M.frameWin);
    wb(u1 - fr, u1 + 0.01, s + fr - 0.002, h - fr + 0.002, -dF / 2 + 0.001, dF / 2 - 0.001, M.frameWin);
    const cols = Math.max(1, Math.round(o.width / 0.9));
    for (let i = 1; i < cols; i++) {                                                         // mullions
      const x = u0 + (o.width * i) / cols;
      wb(x - 0.02, x + 0.02, s + fr - 0.002, h - fr + 0.002, -dF / 2 + 0.002, dF / 2 - 0.002, M.frameWin);
    }
    wb(u0 + fr, u1 - fr, s + fr, h - fr, -0.004, 0.004, M.glass, { cast: false, receive: false }).renderOrder = 5;
    wb(u0 - 0.05, u1 + 0.05, s - 0.012, s + 0.025, -t / 2 - 0.035, t / 2 + 0.035, M.frameWin);   // sill board
  }

  function addArch({ wb, t }, o) {
    stats.arches++;
    wb(o.u0, o.u1, 0, FLOOR + 0.004, -t / 2, t / 2, M.threshold, { cast: false });
  }

  function addDoor({ w, wb, horiz, t, c }, o) {
    stats.doors++;
    const fr = ASSUME.frame, dF = t + 0.02;
    const { u0, u1 } = o, hd = o.head;
    wb(u0 - 0.01, u0 + fr, 0, hd - fr, -dF / 2, dF / 2, M.frameDoor);
    wb(u1 - fr, u1 + 0.01, 0, hd - fr, -dF / 2, dF / 2, M.frameDoor);
    wb(u0 - 0.01, u1 + 0.01, hd - fr, hd + 0.01, -dF / 2 - 0.004, dF / 2 + 0.004, M.frameDoor);
    wb(u0, u1, 0, FLOOR + 0.002, -t / 2, t / 2, M.threshold, { cast: false });                // threshold

    // swing side (+1 = +x / +z, -1 = -x / -z)
    let n;
    if (o.swing) n = (o.swing === 'south' || o.swing === 'east') ? 1 : -1;
    else {                                                          // default: opens into the non-corridor room
      const mid = (u0 + u1) / 2;
      const test = (sgn) => {
        const d = sgn * (t / 2 + 0.4);
        return horiz ? roomAt(mid, c + d) : roomAt(c + d, mid);
      };
      const a = test(1), b = test(-1);
      n = (a && a !== 'Corridor') ? 1 : (b && b !== 'Corridor') ? -1 : 1;
    }
    const atEnd = o.hinge === 'end';
    const hingeU = atEnd ? u1 : u0, dirIn = atEnd ? -1 : 1;
    const uc = hingeU + dirIn * (fr + 0.003 + 0.02);
    const L = o.width - 0.02;
    const d0 = n > 0 ? 0 : -L, d1 = n > 0 ? L : 0;
    const mat = (w.id === 'W14' && o.offset === 0) ? M.doorEntrance : M.doorLeaf;
    if (w.id === 'W14' && o.offset === 0) {                          // main flat door: drawn closed, filling the opening
      const lu0 = u0 + fr, lu1 = u1 - fr;
      wb(lu0, lu1, 0.02, hd - fr - 0.005, -0.025, 0.025, mat);
      const hu = atEnd ? lu0 + 0.1 : lu1 - 0.1;                    // handle at the free edge
      wb(hu - 0.07, hu + 0.07, 0.97, 0.995, -0.045, 0.045, M.steel);
      CLOSED_DOORS.push(horiz ? [u0, c - t / 2, u1, c + t / 2] : [c - t / 2, u0, c + t / 2, u1]);
      return;
    }
    wb(uc - 0.02, uc + 0.02, 0.02, hd - fr - 0.005, d0, d1, mat);                                // leaf, open 90 deg
    const hx0 = n > 0 ? L - 0.14 : -(L - 0.03), hx1 = n > 0 ? L - 0.03 : -(L - 0.14);
    wb(uc - 0.034, uc + 0.034, 0.97, 0.995, Math.min(hx0, hx1), Math.max(hx0, hx1), M.steel);     // handle
  }

  function addSliding({ wb, t }, o) {
    stats.sliding++;
    const { u0, u1 } = o, hd = o.head, fr = 0.04;
    const pw = o.width * 0.56;
    wb(u0 - 0.005, u1 + 0.005, hd - 0.06, hd, -t / 2 + 0.005, t / 2 - 0.005, M.alu);              // top track
    wb(u0, u1, 0, FLOOR + 0.004, -t / 2, t / 2, M.threshold, { cast: false });                    // sill / threshold
    wb(u0, u1, FLOOR + 0.004, FLOOR + 0.014, -0.04, 0.04, M.alu);                                // bottom track
    const panel = (a, b, d) => {
      const d0 = d - 0.014, d1 = d + 0.014, v0 = FLOOR + 0.014, v1 = hd - 0.06;
      wb(a, b, v0, v0 + fr, d0, d1, M.alu);
      wb(a, b, v1 - fr, v1, d0, d1, M.alu);
      wb(a, a + fr, v0 + fr - 0.002, v1 - fr + 0.002, d0 + 0.001, d1 - 0.001, M.alu);
      wb(b - fr, b, v0 + fr - 0.002, v1 - fr + 0.002, d0 + 0.001, d1 - 0.001, M.alu);
      wb(a + fr, b - fr, v0 + fr, v1 - fr, d - 0.003, d + 0.003, M.glass, { cast: false, receive: false }).renderOrder = 5;
    };
    panel(u0 + 0.01, u0 + pw, -0.03);
    panel(u1 - pw, u1 - 0.01, 0.03);
  }

  // ---- kitchen bar W13 (worktop over base cabinets, overhanging on the Living side)
  function buildBar(w) {
    const h = w.height || 0.9, t = w.thickness, cd = w.cabinet_depth || 0.6;
    const x0 = w.start[0], x1 = w.end[0], cz = w.start[1];
    const zN = cz - t / 2, zS = cz + t / 2;
    const g = new THREE.Group();
    G.fixtures.add(g);
    const bodyH = h - 0.04;
    box(g, [x0 + 0.004, zS - cd, x1 - 0.004, zS - 0.004], 0.0, bodyH, M.slate, { name: 'bar cabinets' });
    box(g, [x0, zN, x1, zS], bodyH, h, M.granite, { name: 'bar worktop' });
    // door fronts on the kitchen side
    const n = Math.max(2, Math.round((x1 - x0) / 0.6));
    const dw = (x1 - x0 - 0.016) / n;
    for (let i = 0; i < n; i++) {
      const cx = x0 + 0.008 + dw * (i + 0.5);
      box(g, [cx - dw / 2 + 0.003, zS - 0.004, cx + dw / 2 - 0.003, zS + 0.014], 0.08, bodyH - 0.02, M.slate);
      box(g, [cx - 0.1, zS + 0.012, cx + 0.1, zS + 0.024], bodyH - 0.1, bodyH - 0.088, M.steel);
    }
  }

  // -------- columns
  for (const col of plan.columns || []) {
    box(G.walls, [col.centre[0] - col.w / 2, col.centre[1] - col.h / 2, col.centre[0] + col.w / 2, col.centre[1] + col.h / 2],
      BELOW + 0.01, H + 0.004, M.column, { name: 'column' });
  }

  // -------- ceilings + roof
  const ceilRect = (rect) => {
    box(G.ceil, rect, H - 0.045, H - 0.025, M.ceiling, { cast: true, receive: true, name: 'ceiling', worldUV: true });
    stats.ceilings++;
  };
  for (const r of rooms) { ceilRect(r.rect); if (r.extra_rect) ceilRect(r.extra_rect); }
  for (const o of plan.outdoor) ceilRect(o.rect);

  const rx0 = minX - ASSUME.roofOver, rz0 = minZ - ASSUME.roofOver, rx1 = maxX + ASSUME.roofOver, rz1 = maxZ + ASSUME.roofOver;
  const roofY0 = H - 0.02, roofY1 = H - 0.02 + ASSUME.roofT;
  box(G.roof, [rx0, rz0, rx1, rz1], roofY0, roofY1, [M.roofEdge, M.roofEdge, M.roofTop, M.ceiling, M.roofEdge, M.roofEdge], { name: 'roof slab' });
  const pr = 0.07, ph = 0.22;                                       // low roof edge upstand
  box(G.roof, [rx0, rz0, rx1, rz0 + pr], roofY1 - 0.002, roofY1 + ph, M.roofEdge);
  box(G.roof, [rx0, rz1 - pr, rx1, rz1], roofY1 - 0.002, roofY1 + ph, M.roofEdge);
  box(G.roof, [rx0, rz0 + pr, rx0 + pr, rz1 - pr], roofY1 - 0.002, roofY1 + ph, M.roofEdge);
  box(G.roof, [rx1 - pr, rz0 + pr, rx1, rz1 - pr], roofY1 - 0.002, roofY1 + ph, M.roofEdge);

  // -------- kitchen fixtures
  buildKitchen(plan);

  // -------- furniture and lamps
  buildFurniture();
  buildLamps();

  // -------- walking obstacles for POV mode (plan-space rectangles). Walls block everywhere except through
  // door / sliding door / arch openings; windows stay solid; columns, kitchen units and furniture block too.
  WORLD.minX = minX; WORLD.maxX = maxX; WORLD.minZ = minZ; WORLD.maxZ = maxZ;
  for (const w of plan.walls) {
    if (w.kind === 'opening') continue;                       // W13c: open side
    const horiz = isH(w), h = w.thickness / 2;
    const a0 = horiz ? w.start[0] : w.start[1], a1 = horiz ? w.end[0] : w.end[1];
    const c = horiz ? w.start[1] : w.start[0];
    const gaps = (w.openings || []).filter((o) => o.type === 'door' || o.type === 'sliding_door' || o.type === 'arch')
      .map((o) => [a0 + o.offset, a0 + o.offset + o.width]).sort((p, q) => p[0] - q[0]);
    const span = (u0, u1) => { if (u1 - u0 > 0.001) OBST.push(horiz ? [u0, c - h, u1, c + h] : [c - h, u0, c + h, u1]); };
    let cur = a0;
    for (const [g0, g1] of gaps) { span(cur, g0); cur = Math.max(cur, g1); }
    span(cur, a1);
  }
  for (const col of plan.columns || []) {
    OBST.push([col.centre[0] - col.w / 2, col.centre[1] - col.h / 2, col.centre[0] + col.w / 2, col.centre[1] + col.h / 2]);
  }
  for (const r of CLOSED_DOORS) OBST.push(r);

  // -------- soft contact shadows on the floor under standing furniture (grounds each piece like real occlusion)
  const contactTex = texContact();
  const contactMat = new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: contactTex, transparent: true, opacity: 0.42, depthWrite: false });
  const contact = new THREE.Group();
  contact.name = 'contact shadows';
  const cBox = new THREE.Box3();
  for (const obj of [...G.furn.children]) {
    if (obj.userData.noContact) continue;
    cBox.setFromObject(obj);
    if (cBox.isEmpty() || cBox.min.y - FLOOR > 0.15 || cBox.max.y - FLOOR < 0.25) continue;   // skip wall art and flat rugs
    const w = cBox.max.x - cBox.min.x, d = cBox.max.z - cBox.min.z;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w * 1.55, d * 1.55), contactMat);
    m.rotation.x = -Math.PI / 2;
    m.position.set((cBox.min.x + cBox.max.x) / 2, FLOOR + 0.0012, (cBox.min.z + cBox.max.z) / 2);
    m.renderOrder = 1;
    contact.add(m);
  }
  G.furn.add(contact);
  // Furniture and kitchen units do NOT block walking: you can walk straight through them (user request).

  // -------- measured extents for the Checks panel
  const wallBox = new THREE.Box3().setFromObject(G.walls);
  return { floorMeshes, wallBox, minX, maxX, minZ, maxZ };
}

// ---------------------------------------------------------------------------------------------
// Kitchen (from kitchen_fixtures, fronts face the aisle)
// ---------------------------------------------------------------------------------------------
function placeG(g, x, z, rotDeg = 0, y = FLOOR - 0.002, parent = G.furn) {
  g.position.set(x, y, z);
  g.rotation.y = THREE.MathUtils.degToRad(rotDeg);
  parent.add(g);
  return g;
}

function cabinet(g, w, d, h, nDoors, front = M.slate, o = {}) {
  P(g, w - 0.004, 0.1, d - 0.05, 0, 0, -0.01, M.black, 0.002);                         // plinth
  P(g, w - 0.004, h - 0.1, d - 0.004, 0, 0.1, 0, M.offwhite, 0.004);                   // carcass
  const dw = (w - 0.008) / nDoors;
  for (let i = 0; i < nDoors; i++) {
    const x = -w / 2 + 0.004 + dw * (i + 0.5);
    P(g, dw - 0.006, h - 0.14, 0.02, x, 0.11, d / 2 + 0.008, front, 0.004);
    const hx = nDoors === 1 ? 0 : x + (i % 2 === 0 ? dw / 2 - 0.05 : -dw / 2 + 0.05);
    P(g, 0.012, o.tall ? 0.5 : 0.14, 0.014, hx, o.tall ? 0.9 : h - 0.28, d / 2 + 0.03, M.steel, 0.004);
  }
}

function buildKitchen(plan) {
  const g = G.fixtures;
  const fx = Object.fromEntries((plan.kitchen_fixtures || []).map((f) => [f.id, f]));
  const sh = 0.002;
  const R = (f) => [f.rect[0] + sh, f.rect[1] + sh, f.rect[2] - sh, f.rect[3] - sh];
  const dims = (r) => ({ w: r[2] - r[0], d: r[3] - r[1], cx: (r[0] + r[2]) / 2, cz: (r[1] + r[3]) / 2 });
  const BH = 0.86;
  const add = (grp, cx, cz, rot) => { placeG(grp, cx, cz, rot, FLOOR - 0.002, g); };

  // south run: fronts face north (-z) => rot 180
  const run = (id, build) => {
    const f = fx[id]; if (!f) return;
    const r = R(f), { w, d, cx, cz } = dims(r);
    const grp = new THREE.Group(); build(grp, w, d); add(grp, cx, cz, 180);
  };
  run('K08', (grp, w, d) => cabinet(grp, w, d, BH, 2));
  run('K05', (grp, w, d) => cabinet(grp, w, d, BH, 1));
  run('K11', (grp, w, d) => cabinet(grp, w, d, BH, 2));
  run('K03', (grp, w, d) => {                               // washer
    P(grp, w, 0.85, d, 0, 0, 0, M.white, 0.01);
    P(grp, w - 0.04, 0.05, 0.02, 0, 0.77, d / 2 + 0.008, M.steelDark, 0.006);
    Cz(grp, 0.2, 0.03, 0, 0.4, d / 2 + 0.01, M.steel);
    Cz(grp, 0.15, 0.04, 0, 0.4, d / 2 + 0.012, M.blackGlass);
  });
  run('K04', (grp, w, d) => {                               // dishwasher
    P(grp, w, 0.85, d, 0, 0, 0, M.steel, 0.01);
    P(grp, w - 0.05, 0.05, 0.02, 0, 0.77, d / 2 + 0.006, M.black, 0.006);
    P(grp, w - 0.16, 0.014, 0.03, 0, 0.68, d / 2 + 0.02, M.steelDark, 0.006);
  });
  run('K06', (grp, w, d) => {                               // cooker
    P(grp, w, 0.88, d, 0, 0, 0, M.steel, 0.012);
    P(grp, w - 0.04, 0.016, d - 0.04, 0, 0.88, 0, M.blackGlass, 0.004);
    for (const [bx, bz, br] of [[-0.2, -0.13, 0.08], [0.2, -0.13, 0.065], [-0.2, 0.13, 0.065], [0.2, 0.13, 0.08]])
      Cy(grp, br, br, 0.004, bx, 0.896, bz, M.steelDark, 28);
    P(grp, w - 0.1, 0.5, 0.02, 0, 0.18, d / 2 + 0.006, M.blackGlass, 0.01);
    P(grp, w - 0.2, 0.02, 0.03, 0, 0.74, d / 2 + 0.03, M.steelDark, 0.008);
    P(grp, w - 0.04, 0.07, 0.02, 0, 0.8, d / 2 + 0.004, M.steelDark, 0.006);
  });

  // hood K07 + chimney up to the ceiling
  if (fx.K07) {
    const f = fx.K07, r = R(f), { w, d, cx, cz } = dims(r);
    const grp = new THREE.Group();
    P(grp, w, 0.12, d, 0, 1.5, 0, M.steel, 0.02);
    P(grp, w - 0.1, 0.02, d - 0.06, 0, 1.49, 0, M.steelDark, 0.006);
    P(grp, 0.32, H - 0.05 - 1.62, 0.2, 0, 1.62, 0, M.steel, 0.004);
    add(grp, cx, cz, 0);
  }

  // worktops over the south run (cooker keeps its own top)
  const topSeg = (a, b, z0, z1) => box(g, [a, z0 - 0.02, b, z1], BH, BH + 0.04, M.granite, { name: 'worktop' });
  if (fx.K08 && fx.K06) topSeg(fx.K08.rect[0] + sh, fx.K08.rect[2] - sh, fx.K08.rect[1] + sh, fx.K08.rect[3] - sh);
  if (fx.K05 && fx.K11) topSeg(fx.K05.rect[0] + sh, fx.K11.rect[2] - sh, fx.K05.rect[1] + sh, fx.K05.rect[3] - sh);

  // tall units at the east end: fronts face west (-x) => rot -90
  const tall = (id, h, build) => {
    const f = fx[id]; if (!f) return;
    const r = R(f), { w, d, cx, cz } = dims(r);   // w = along x (depth of unit), d = along z (its width)
    const grp = new THREE.Group(); build(grp, d, w, h); add(grp, cx, cz, -90);
  };
  tall('K01', 2.1, (grp, w, d, h) => {
    cabinet(grp, w, d, h, 2, M.slate, { tall: true });
  });
  tall('K02', 1.85, (grp, w, d, h) => {
    P(grp, w, h, d, 0, 0, 0, M.steel, 0.02);
    P(grp, w - 0.03, 0.01, 0.01, 0, h * 0.34, d / 2 + 0.002, M.steelDark, 0.002);
    P(grp, 0.02, 0.7, 0.03, w / 2 - 0.06, h * 0.55, d / 2 + 0.02, M.steelDark, 0.008);
    P(grp, 0.02, 0.35, 0.03, w / 2 - 0.06, h * 0.12, d / 2 + 0.02, M.steelDark, 0.008);
  });

  // sink run on the west wall: fronts face east (+x) => rot 90, along z
  const west = (id, build) => {
    const f = fx[id]; if (!f) return;
    const r = R(f), { w, d, cx, cz } = dims(r);   // w = along x (depth), d = along z (length)
    const grp = new THREE.Group(); build(grp, d, w); add(grp, cx, cz, 90);
  };
  west('K09', (grp, w, d) => cabinet(grp, w, d, BH, 2));
  west('K10', (grp, w, d) => cabinet(grp, w, d, BH, 1));
  if (fx.K09 && fx.K10) {
    const a = fx.K09.rect, b = fx.K10.rect;
    box(g, [a[0] + sh, a[1] + sh, a[2] + 0.02 - sh, b[3] - sh], BH, BH + 0.04, M.granite, { name: 'worktop (sink run)' });
    const sx = (a[0] + a[2]) / 2 + 0.01, sz = (a[1] + a[3]) / 2;
    const sink = new THREE.Group();
    P(sink, 0.5, 0.016, 0.4, 0, 0, 0, M.steel, 0.004);
    P(sink, 0.44, 0.0172, 0.34, 0, 0, 0, M.steelDark, 0.004);
    Cy(sink, 0.016, 0.016, 0.3, -0.0, 0.016, -0.24, M.steel, 14);
    P(sink, 0.014, 0.014, 0.16, 0, 0.29, -0.17, M.steel, 0.004);
    sink.position.set(sx, BH + 0.04, sz);
    g.add(sink);
  }

  // worktop details: kettle, fruit bowl and a knife block on the south run; utensil jar on the west run
  const onTop = (grp, x, z, rot = 0) => { placeG(grp, x, z, rot, BH + 0.04, g); };
  { const kt = new THREE.Group(); P(kt, 0.16, 0.2, 0.12, 0, 0, 0, M.steel, 0.03); Cy(kt, 0.05, 0.05, 0.02, 0, 0.2, 0, M.black, 14);
    P(kt, 0.02, 0.04, 0.12, 0, 0.16, 0, M.black, 0.008); onTop(kt, 0.75, 7.6); }                 // kettle, on the prep counter
  { const bw = new THREE.Group(); Cy(bw, 0.13, 0.12, 0.06, 0, 0, 0, M.ceramic, 24); Sp(bw, 0.035, 0.05, 0.06, 0, M.leaf);
    Sp(bw, 0.035, -0.03, 0.08, 0.02, M.leaf2); onTop(bw, 2.9, 7.6); }                            // fruit bowl on the counter
  { const kb = new THREE.Group(); P(kb, 0.1, 0.2, 0.06, 0, 0, 0, M.oak, 0.01); for (let i = 0; i < 3; i++) Cy(kb, 0.006, 0.005, 0.2, -0.02 + i * 0.02, 0.2, 0, M.steel, 6);
    onTop(kb, 4.05, 7.6); }                                                                     // knife block
}

// ---------------------------------------------------------------------------------------------
// Furniture (Modern: rounded boxes)
// ---------------------------------------------------------------------------------------------
function sofa(w, d, n, mat, accent, throwMat) {
  const g = new THREE.Group(), L = 0.12;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {            // tapered oak legs, splayed a little
    const leg = Cy(g, 0.03, 0.016, L, sx * (w / 2 - 0.1), 0, sz * (d / 2 - 0.1), M.oakDark, 12);
    leg.rotation.set(sz * 0.05, 0, -sx * 0.05);
  }
  P(g, w, 0.22, d, 0, L, 0, mat, 0.05);
  P(g, w + 0.004, 0.012, d + 0.004, 0, L + 0.16, 0, M.fabricDark, 0.004);                  // dark welt line along the base
  if (throwMat) {                                                                          // blanket draped over the left arm
    const ax = -(w / 2 - 0.08);
    P(g, 0.2, 0.03, 0.46, ax - 0.005, L + 0.5, 0.1, throwMat, 0.012);                        // over the arm
    P(g, 0.03, 0.34, 0.46, ax - 0.105, L + 0.19, 0.1, throwMat, 0.012);                      // down the outside
    P(g, 0.2, 0.004, 0.46, ax - 0.005, L + 0.531, 0.1, M.fabricTerra, 0.002);
  }
  P(g, w, 0.7, 0.24, 0, L, -d / 2 + 0.12, mat, 0.07);
  for (const sx of [-1, 1]) P(g, 0.16, 0.5, d - 0.02, sx * (w / 2 - 0.08), L, 0, mat, 0.06);
  const cw = (w - 0.34) / n;
  for (let i = 0; i < n; i++) {
    const x = -((w - 0.34) / 2) + cw * (i + 0.5);
    P(g, cw - 0.012, 0.14, d - 0.28, x, 0.34, 0.1, mat, 0.05);
    const bk = P(g, cw - 0.02, 0.34, 0.14, x, 0.46, -d / 2 + 0.31, mat, 0.06);
    bk.rotation.x = -0.12;
  }
  if (accent) {
    const c1 = P(g, 0.38, 0.38, 0.1, -w / 2 + 0.32, 0.5, -d / 2 + 0.4, accent, 0.04); c1.rotation.set(-0.18, 0.3, 0.05);
    if (n > 1) { const c2 = P(g, 0.36, 0.36, 0.1, w / 2 - 0.34, 0.5, -d / 2 + 0.4, M.fabricSand, 0.04); c2.rotation.set(-0.18, -0.25, -0.05); }
  }
  return g;
}

// Small armchair (w x d metres), front towards +z like sofa(): slim arms, one seat cushion, a low back, an optional scatter cushion.
function smallChair(w, d, mat, accent) {
  const g = new THREE.Group(), L = 0.12, ar = 0.07;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const leg = Cy(g, 0.026, 0.014, L, sx * (w / 2 - 0.07), 0, sz * (d / 2 - 0.07), M.oakDark, 12);
    leg.rotation.set(sz * 0.05, 0, -sx * 0.05);
  }
  P(g, w, 0.2, d, 0, L, 0, mat, 0.05);
  P(g, w + 0.004, 0.01, d + 0.004, 0, L + 0.15, 0, M.fabricDark, 0.004);
  P(g, w, 0.52, 0.16, 0, L, -d / 2 + 0.08, mat, 0.06);
  for (const sx of [-1, 1]) P(g, ar, 0.36, d - 0.02, sx * (w / 2 - ar / 2), L, 0, mat, 0.04);
  P(g, w - 2 * ar - 0.012, 0.12, d - 0.2, 0, 0.32, 0.06, mat, 0.045);
  if (accent) { const c = P(g, 0.28, 0.28, 0.08, 0.04, 0.46, -d / 2 + 0.26, accent, 0.035); c.rotation.set(-0.2, 0.25, 0.05); }
  return g;
}

// L-shaped sofa, built axis-aligned (place with rotation 0). Origin: the outer corner of the L
// (back of the long side, back of the short arm). Long side runs north (-z) from the origin, backed on the west (x = 0),
// seats facing east (+x); the short arm runs east (+x), backed on the south (z = 0), seats facing north (-z).
// Returned as two groups (long side + arm) so each gets its own floor contact shadow; add both at the same point.
function lSofa(len, arm, d, mat, accent, throwMat) {
  const gL = new THREE.Group(), gA = new THREE.Group(), L = 0.12, bt = 0.24, at = 0.16;
  const leg = (g, x, z) => Cy(g, 0.03, 0.016, L, x, 0, z, M.oakDark, 12);
  for (const [x, z] of [[0.1, -len + 0.1], [d - 0.1, -len + 0.1], [0.1, -0.1], [d - 0.1, -d - 0.1]]) leg(gL, x, z);
  for (const [x, z] of [[arm - 0.1, -0.1], [arm - 0.1, -d + 0.1]]) leg(gA, x, z);
  // bases and welt lines
  P(gL, d, 0.22, len, d / 2, L, -len / 2, mat, 0.05);
  P(gL, d + 0.004, 0.012, len + 0.004, d / 2, L + 0.16, -len / 2, M.fabricDark, 0.004);
  P(gA, arm - d, 0.22, d, d + (arm - d) / 2, L, -d / 2, mat, 0.05);
  P(gA, arm - d + 0.004, 0.012, d + 0.004, d + (arm - d) / 2, L + 0.16, -d / 2, M.fabricDark, 0.004);
  // backs (long side: along the west edge; arm: along the south edge) and the two end arm rests
  P(gL, bt, 0.7, len, bt / 2, L, -len / 2, mat, 0.07);
  P(gA, arm - bt, 0.7, bt, bt + (arm - bt) / 2, L, -bt / 2, mat, 0.07);
  P(gL, d - 0.02, 0.5, at, d / 2 + 0.01, L, -len + at / 2, mat, 0.06);        // north end arm rest
  P(gA, at, 0.5, d - 0.02, arm - at / 2, L, -d / 2 - 0.01, mat, 0.06);        // east end arm rest
  // seat cushions: two on the long side, one in the corner, one on the arm
  const sLong = len - at - d, cwL = sLong / 2;
  for (let i = 0; i < 2; i++) {
    const z = -len + at + cwL * (i + 0.5);
    P(gL, d - bt - 0.02, 0.14, cwL - 0.012, bt + (d - bt) / 2, 0.34, z, mat, 0.05);
    const bk = P(gL, 0.14, 0.34, cwL - 0.02, bt + 0.07, 0.46, z, mat, 0.06); bk.rotation.z = 0.12;
  }
  P(gL, d - bt - 0.02, 0.14, d - bt - 0.012, bt + (d - bt) / 2, 0.34, -bt - (d - bt) / 2, mat, 0.05);   // corner seat
  { const bk = P(gL, 0.14, 0.34, d - bt - 0.02, bt + 0.07, 0.46, -bt - (d - bt) / 2, mat, 0.06); bk.rotation.z = 0.12; }
  const sArm = arm - at - d;
  const cwA = sArm / 2;                                                           // the arm has two seats
  for (let i = 0; i < 2; i++) {
    const x = d + cwA * (i + 0.5);
    P(gA, cwA - 0.012, 0.14, d - bt - 0.02, x, 0.34, -bt - (d - bt) / 2, mat, 0.05);
    const bk = P(gA, cwA - 0.02, 0.34, 0.14, x, 0.46, -bt - 0.07, mat, 0.06); bk.rotation.x = 0.12;
  }
  // scatter cushions and a throw over the north arm rest
  if (accent) {
    const c1 = P(gL, 0.1, 0.38, 0.38, bt + 0.1, 0.5, -len + at + 0.28, accent, 0.04); c1.rotation.set(0.05, 0.3, 0.18);
    const c2 = P(gL, 0.1, 0.36, 0.36, bt + 0.12, 0.5, -bt - 0.2, M.fabricSand, 0.04); c2.rotation.set(-0.05, -0.6, 0.18);
  }
  if (throwMat) {
    P(gL, 0.46, 0.03, 0.2, d / 2 + 0.1, L + 0.5, -len + 0.075, throwMat, 0.012);           // over the arm rest
    P(gL, 0.46, 0.34, 0.03, d / 2 + 0.1, L + 0.19, -len - 0.03, throwMat, 0.012);          // down the outside
  }
  return [gL, gA];
}

function table(w, d, h, topMat, legMat, round = false) {
  const g = new THREE.Group();
  if (round) Cy(g, w / 2, w / 2, 0.035, 0, h - 0.035, 0, topMat, 40);
  else P(g, w, 0.04, d, 0, h - 0.04, 0, topMat, 0.015);
  if (round) { Cy(g, 0.03, 0.03, h - 0.04, 0, 0, 0, legMat, 12); Cy(g, 0.22, 0.22, 0.02, 0, 0, 0, legMat, 24); }
  else for (const sx of [-1, 1]) for (const sz of [-1, 1]) P(g, 0.05, h - 0.04, 0.05, sx * (w / 2 - 0.08), 0, sz * (d / 2 - 0.08), legMat, 0.01);
  return g;
}

function chair(seatMat, legMat = M.black) {
  const g = new THREE.Group();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) Cy(g, 0.012, 0.01, 0.44, sx * 0.19, 0, sz * 0.19, legMat, 8);
  P(g, 0.44, 0.05, 0.44, 0, 0.44, 0, seatMat, 0.02);
  P(g, 0.42, 0.4, 0.04, 0, 0.49, -0.2, seatMat, 0.02);
  return g;
}

function bedGroup(w, l, duvet) {
  const g = new THREE.Group();
  P(g, w + 0.04, 0.26, l, 0, 0.08, 0, M.oakDark, 0.03);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) P(g, 0.06, 0.08, 0.06, sx * (w / 2 - 0.05), 0, sz * (l / 2 - 0.06), M.black, 0.01);
  P(g, w + 0.14, 0.95, 0.1, 0, 0.08, -l / 2 + 0.05, M.fabricGrey, 0.04);                 // upholstered headboard
  for (let i = 0; i < 5; i++) {                                                        // padded channels on the headboard
    const cw = (w + 0.1) / 5;
    P(g, cw - 0.012, 0.58, 0.03, -(w + 0.1) / 2 + cw * (i + 0.5), 0.4, -l / 2 + 0.1, M.fabricGrey, 0.014);
  }
  P(g, w - 0.06, 0.22, l - 0.12, 0, 0.34, 0.03, M.white, 0.07);                         // mattress
  P(g, w - 0.02, 0.07, l - 0.84, 0, 0.5, 0.4, duvet, 0.035);                           // duvet
  const dz0 = 0.4 - (l - 0.84) / 2;
  P(g, w - 0.035, 0.078, 0.3, 0, 0.5, dz0 + 0.15, M.white, 0.035);                     // sheet folded back over the duvet
  for (const sx of [-1, 1]) P(g, 0.035, 0.24, l - 0.92, sx * (w / 2 - 0.015), 0.31, 0.4, duvet, 0.016);   // duvet drops down both sides
  P(g, w - 0.1, 0.075, 0.38, 0, 0.5, l / 2 - 0.2, M.fabricSand, 0.03);                 // throw at the foot
  P(g, w - 0.1, 0.079, 0.035, 0, 0.5, l / 2 - 0.12, M.fabricTerra, 0.012);
  for (const sx of [-1, 1]) {
    const eu = P(g, w / 2 - 0.12, 0.5, 0.13, sx * (w / 4), 0.5, -l / 2 + 0.2, M.offwhite, 0.05);         // large pillows against the headboard
    eu.rotation.x = -0.22;
    const pl = P(g, w / 2 - 0.1, 0.13, 0.4, sx * (w / 4), 0.54, -l / 2 + 0.5, M.white, 0.06);           // sleeping pillows
    pl.rotation.x = -0.1;
  }
  const c1 = P(g, 0.4, 0.1, 0.4, -0.2, 0.57, -l / 2 + 1.0, M.fabricSand, 0.04); c1.rotation.y = 0.3;   // cushion lying on the duvet
  return g;
}

function lampShade(g, x, y, z) {
  Cy(g, 0.03, 0.04, 0.02, x, y, z, M.black, 14);
  Cy(g, 0.012, 0.012, 0.16, x, y + 0.02, z, M.brass, 8);
  Cy(g, 0.08, 0.12, 0.18, x, y + 0.17, z, lampMat(0xffe2b0), 24);
}

function bedside(withLamp = true) {
  const g = new THREE.Group();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) Cy(g, 0.012, 0.009, 0.14, sx * 0.19, 0, sz * 0.16, M.black, 8);
  P(g, 0.46, 0.3, 0.4, 0, 0.14, 0, M.oak, 0.02);
  P(g, 0.4, 0.1, 0.012, 0, 0.3, 0.2, M.oakDark, 0.004);
  P(g, 0.12, 0.012, 0.012, 0, 0.345, 0.212, M.brass, 0.004);
  P(g, 0.4, 0.1, 0.012, 0, 0.17, 0.2, M.oakDark, 0.004);                               // second drawer
  P(g, 0.12, 0.012, 0.012, 0, 0.215, 0.212, M.brass, 0.004);
  P(g, 0.15, 0.028, 0.11, 0.13, 0.44, 0.07, M.fabricNavy, 0.006);                      // books
  P(g, 0.13, 0.022, 0.1, 0.13, 0.468, 0.07, M.fabricTerra, 0.006);
  Cy(g, 0.03, 0.026, 0.09, -0.15, 0.44, 0.08, M.glass, 14);                            // glass of water
  if (withLamp) lampShade(g, 0, 0.44, -0.04);
  return g;
}

function wardrobe(w, d, h, panelMat) {
  const g = new THREE.Group();
  P(g, w, h, d, 0, 0, 0, M.offwhite, 0.01);
  const n = Math.max(2, Math.round(w / 0.5)), pw = (w - 0.02) / n;
  for (let i = 0; i < n; i++) {
    const x = -w / 2 + 0.01 + pw * (i + 0.5);
    P(g, pw - 0.008, h - 0.06, 0.02, x, 0.03, d / 2 + 0.009, panelMat, 0.004);
    P(g, 0.012, 0.5, 0.016, x + (i % 2 ? -1 : 1) * (pw / 2 - 0.05), 0.95, d / 2 + 0.03, M.black, 0.004);
  }
  return g;
}

function dresser(w, d, h) {
  const g = new THREE.Group();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) Cy(g, 0.016, 0.012, 0.16, sx * (w / 2 - 0.08), 0, sz * (d / 2 - 0.06), M.black, 8);
  P(g, w, h - 0.16, d, 0, 0.16, 0, M.oak, 0.02);
  const dh = (h - 0.2) / 3;
  for (let i = 0; i < 3; i++) {
    P(g, w - 0.06, dh - 0.012, 0.018, 0, 0.18 + i * dh, d / 2 + 0.007, M.oakDark, 0.006);
    P(g, 0.16, 0.012, 0.016, 0, 0.18 + i * dh + dh / 2, d / 2 + 0.026, M.brass, 0.004);
  }
  return g;
}

function deskSet() {
  const g = new THREE.Group();
  P(g, 1.2, 0.03, 0.55, 0, 0.72, 0, M.oak, 0.012);
  for (const sx of [-1, 1]) P(g, 0.03, 0.72, 0.5, sx * 0.56, 0, 0, M.white, 0.008);
  P(g, 0.56, 0.33, 0.02, 0, 0.9, -0.12, M.black, 0.008);        // monitor
  P(g, 0.04, 0.16, 0.04, 0, 0.75, -0.12, M.steelDark, 0.01);
  P(g, 0.16, 0.012, 0.1, 0, 0.75, -0.12, M.steelDark, 0.004);
  P(g, 0.42, 0.012, 0.14, 0, 0.75, 0.12, M.black, 0.005);       // keyboard
  return g;
}

// dressing desk: white frame, a three-drawer unit on the +x end, a small tray with bottles and a lamp.
// Group origin is the centre of the desk footprint; the drawers face +z (into the room).
function dressingDesk(w = 0.9, d = 0.42) {
  const g = new THREE.Group();
  P(g, w, 0.03, d, 0, 0.73, 0, M.offwhite, 0.012);                                   // top
  P(g, 0.03, 0.73, d - 0.04, -w / 2 + 0.015, 0, 0, M.offwhite, 0.008);               // open end (left)
  P(g, 0.3, 0.73, d - 0.04, w / 2 - 0.15, 0, 0, M.offwhite, 0.008);                  // drawer unit (right)
  for (let i = 0; i < 3; i++) {
    P(g, 0.27, 0.19, 0.016, w / 2 - 0.15, 0.08 + i * 0.22, d / 2 - 0.02, M.oak, 0.005);
    P(g, 0.1, 0.012, 0.014, w / 2 - 0.15, 0.17 + i * 0.22, d / 2 - 0.004, M.brass, 0.004);
  }
  P(g, 0.5, 0.02, d - 0.06, -0.16, 0.4, 0, M.offwhite, 0.006);                       // lower shelf under the open end
  P(g, 0.3, 0.012, 0.18, -0.1, 0.745, -0.02, M.oak, 0.005);                           // tray on the top
  Cy(g, 0.025, 0.03, 0.12, -0.2, 0.757, -0.02, M.ceramic, 14);                        // bottles
  Cy(g, 0.018, 0.018, 0.08, -0.04, 0.757, -0.02, M.brass, 12);
  lampShade(g, -0.3, 0.745, 0.06);                                                    // small lamp
  return g;
}

function dressingStool() {
  const g = new THREE.Group();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) Cy(g, 0.012, 0.01, 0.4, sx * 0.13, 0, sz * 0.13, M.brass, 8);
  Cy(g, 0.19, 0.19, 0.07, 0, 0.4, 0, M.fabricSand, 28);
  return g;
}

function deskChair() {
  const g = new THREE.Group();
  Cy(g, 0.26, 0.26, 0.03, 0, 0.04, 0, M.black, 5);
  Cy(g, 0.025, 0.025, 0.35, 0, 0.06, 0, M.steelDark, 10);
  P(g, 0.46, 0.07, 0.46, 0, 0.4, 0, M.fabricDark, 0.03);
  P(g, 0.44, 0.5, 0.06, 0, 0.47, -0.21, M.fabricDark, 0.03);
  return g;
}

function plant(h = 1.0, r = 0.2) {
  const g = new THREE.Group();
  Cy(g, r * 0.82, r * 0.6, 0.32, 0, 0, 0, M.pot, 20);
  Cy(g, 0.012, 0.016, h * 0.5, 0, 0.3, 0, M.oakDark, 6);
  const R = rng(Math.floor(h * 100 + r * 1000));
  for (let i = 0; i < 7; i++) {
    const a = R() * 6.28, rad = R() * r * 0.9;
    Sp(g, r * (0.55 + R() * 0.35), Math.cos(a) * rad, 0.45 + h * 0.55 * R(), Math.sin(a) * rad, R() < 0.5 ? M.leaf : M.leaf2);
  }
  return g;
}

function artwork(w, h, colors) {
  const g = new THREE.Group();
  P(g, w, h, 0.03, 0, 0, 0, M.black, 0.004);
  const inner = P(g, w - 0.06, h - 0.06, 0.012, 0, 0.03, 0.012, M.offwhite, 0.002);
  void inner;
  const R = rng(Math.floor(w * 977 + h * 131));
  colors.forEach((c, i) => {
    const bw = (w - 0.14) * (0.25 + R() * 0.35), bh = (h - 0.14) * (0.3 + R() * 0.5);
    P(g, bw, bh, 0.006, (R() - 0.5) * (w - 0.14 - bw), 0.07 + R() * (h - 0.14 - bh), 0.02 + i * 0.001, std(c, 0.9), 0.002);
  });
  return g;
}

function rug(w, d, mat) {
  const g = new THREE.Group();
  P(g, w, 0.012, d, 0, 0, 0, mat, 0.005);
  if (!rug.inner.has(mat)) rug.inner.set(mat, std(new THREE.Color(mat.color).lerp(new THREE.Color(0xffffff), 0.22), 1.0));
  P(g, w - 0.12, 0.0135, d - 0.12, 0, 0, 0, rug.inner.get(mat), 0.004);                  // lighter inner field, thin border all round
  return g;
}
rug.inner = new Map();

// coffee table: top with an apron, tapered legs and a lower shelf
function coffeeTable(w, d, h) {
  const g = new THREE.Group();
  P(g, w, 0.035, d, 0, h - 0.035, 0, M.oak, 0.012);
  P(g, w - 0.12, 0.06, d - 0.12, 0, h - 0.095, 0, M.oakDark, 0.008);                       // apron under the top
  P(g, w - 0.14, 0.02, d - 0.14, 0, 0.12, 0, M.oak, 0.006);                                // lower shelf
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) Cy(g, 0.026, 0.016, h - 0.035, sx * (w / 2 - 0.07), 0, sz * (d / 2 - 0.07), M.black, 10);
  return g;
}

// floor lamp: round base, thin pole, drum shade that glows with the ceiling lamps
function floorLamp(h = 1.6) {
  const g = new THREE.Group();
  Cy(g, 0.14, 0.15, 0.025, 0, 0, 0, M.black, 28);
  Cy(g, 0.011, 0.011, h - 0.25, 0, 0.025, 0, M.brass, 8);
  Cy(g, 0.15, 0.2, 0.26, 0, h - 0.27, 0, lampMat(0xffe2b0), 28);
  return g;
}

// small round side table
function sideTable(r = 0.2, h = 0.5) {
  const g = new THREE.Group();
  Cy(g, r, r, 0.03, 0, h - 0.03, 0, M.oak, 32);
  Cy(g, 0.02, 0.02, h - 0.05, 0, 0.02, 0, M.black, 10);
  Cy(g, r * 0.7, r * 0.7, 0.02, 0, 0, 0, M.black, 28);
  return g;
}

// bench at the foot of a bed
function bench(w = 1.2, d = 0.4) {
  const g = new THREE.Group();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) Cy(g, 0.022, 0.014, 0.2, sx * (w / 2 - 0.06), 0, sz * (d / 2 - 0.06), M.oakDark, 10);
  P(g, w, 0.08, d, 0, 0.2, 0, M.oak, 0.02);
  P(g, w - 0.04, 0.09, d - 0.04, 0, 0.27, 0, M.fabricSand, 0.04);
  return g;
}

// curtain hung on a rod, in the local frame of a group whose origin is on the wall face (front = +z, into the room).
// rod: rod length; panel: width of each gathered panel; top: rod height above the group's y (the floor); sheer: width of a thin curtain behind
function curtains(rod, panel, top, mat, sheerW = 0, bottom = 0.015, off = 0.1, sides = [-1, 1]) {
  const g = new THREE.Group();
  g.userData.noContact = true;
  const rm = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, rod, 12), M.brass);
  rm.rotation.z = Math.PI / 2; rm.position.set(0, top, off); rm.castShadow = true; g.add(rm);
  for (const sx of [-1, 1]) {
    Sp(g, 0.022, sx * (rod / 2 + 0.01), top, off, M.brass);
    P(g, 0.012, 0.03, off, sx * (rod / 2 - 0.12), top - 0.015, off / 2, M.brass, 0.003);    // wall brackets
  }
  const Hc = top - 0.03 - bottom;                              // panels hang from the rod, ending at `bottom` (just above the floor by default)
  const folds = Math.max(5, Math.round(panel / 0.075));
  for (const sx of sides) {
    const x0 = sx * (rod / 2 - panel / 2 - 0.01);
    for (let i = 0; i < folds; i++) {
      const fw = panel / folds, x = x0 - panel / 2 + fw * (i + 0.5);
      const zz = off - 0.015 + (i % 2 ? 0.026 : 0);
      P(g, fw * 1.22, Hc, 0.026, x, bottom, zz, mat, 0.012);
    }
    P(g, panel + 0.01, 0.026, 0.05, x0, top - 0.04, off, mat, 0.012);                       // header above the folds
  }
  if (sheerW > 0) {
    const sh = new THREE.Mesh(new THREE.PlaneGeometry(sheerW, Hc), M.sheer);
    sh.position.set(0, bottom + Hc / 2, off - 0.045); g.add(sh);
  }
  return g;
}

// wall switch / socket plate; face = direction the plate looks (into the room)
function wallPlate(x, z, face, y, kind = 'switch') {
  const g = new THREE.Group();
  P(g, 0.086, 0.086, 0.01, 0, -0.043, 0.005, M.white, 0.006);
  if (kind === 'switch') { P(g, 0.028, 0.05, 0.007, 0, -0.025, 0.012, M.offwhite, 0.004); }
  else { for (const sx of [-1, 1]) Cy(g, 0.008, 0.008, 0.004, sx * 0.016, -0.012, 0.011, M.black, 10).rotation.x = Math.PI / 2; }
  const rot = { N: 180, S: 0, E: 90, W: -90 }[face];
  placeG(g, x, z, rot, y, G.fixtures);
}

// skirting boards: a plain strip with a thin cap along each interior wall run, skipping doorways
// axis 'x': runs along x between a and b, standing on the wall face at plane c; dir +1 / -1 = the side the room is on
function skirting(axis, a, b, c, dir) {
  const t = 0.014, h = 0.1, tc = t + 0.006;
  const fp = (th) => (axis === 'x' ? [a, dir > 0 ? c : c - th, b, dir > 0 ? c + th : c] : [dir > 0 ? c : c - th, a, dir > 0 ? c + th : c, b]);
  box(G.fixtures, fp(t), FLOOR, FLOOR + h, M.skirt, { cast: false });
  box(G.fixtures, fp(tc), FLOOR + h, FLOOR + h + 0.012, M.skirt, { cast: false });
}

// ---------------------------------------------------------------------------------------------
// single-sided shower cabin: one glass panel on the room side (front = +z), tray on the floor,
// steel frame posts, wall-mounted mixer and shower head on the back (north) wall.
// The two free sides sit against the room's north and east walls, so the cabin is placed in that corner.
function showerCabin(w, d) {
  const g = new THREE.Group();
  const hgt = 2.0;
  P(g, w, 0.04, d, 0, 0, 0, M.ceramic, 0.015);                                              // tray
  Cy(g, 0.03, 0.03, 0.006, 0, 0.04, 0, M.steel, 16);                                         // drain
  const panel = P(g, w - 0.02, hgt, 0.008, 0, 0.04, d / 2 - 0.01, M.glass, 0.002);           // single glass panel
  panel.castShadow = false; panel.renderOrder = 5;
  for (const x of [-w / 2 + 0.015, w / 2 - 0.015])
    P(g, 0.03, hgt, 0.03, x, 0.04, d / 2 - 0.02, M.steel, 0.006);                            // frame posts at the open edge
  P(g, w, 0.02, 0.03, 0, hgt + 0.04, d / 2 - 0.02, M.steel, 0.006);                          // top rail
  P(g, w, 0.02, 0.03, 0, 0.06, d / 2 - 0.02, M.steel, 0.006);                                // bottom rail
  P(g, 0.1, 0.12, 0.04, 0.25, 1.0, -d / 2 + 0.02, M.steel, 0.02);                            // mixer on the back wall
  P(g, 0.035, 0.035, 0.12, 0.25, 1.06, -d / 2 + 0.08, M.steel, 0.01);                         // mixer spout
  P(g, 0.025, 0.9, 0.025, 0.25, 1.1, -d / 2 + 0.03, M.steel, 0.008);                         // wall riser to the head
  P(g, 0.06, 0.02, 0.06, 0.25, 1.98, -d / 2 + 0.05, M.steel, 0.008);                         // shower arm
  Cy(g, 0.1, 0.1, 0.012, 0.25, 1.96, -d / 2 + 0.12, M.steel, 28);                            // shower head (disc)
  return g;
}

function buildFurniture() {
  const F = G.furn;
  const add = (grp, x, z, rot = 0, y = FLOOR - 0.002) => { placeG(grp, x, z, rot, y, F); furnCount++; return grp; };

  // ---- Living / Dining
  add(rug(2.6, 1.9, M.rugA), 2.0, 2.3, 0, FLOOR + 0.0004);
  // L-shaped sofa: long side on the west wall facing east (back at x 0.32, clear of the west window curtains),
  // z 1.35 (just south of the column) to 3.65; the short arm at the south end reaches east to x 2.62 (lengthened 0.7 by user note 2), facing north, next to the dining table
  for (const part of lSofa(2.3, 2.3, 0.9, M.fabricGrey, M.fabricTerra, M.fabricNavy)) add(part, 0.32, 3.65, 0);
  // two small armchairs at the north window (W01, centre x 2.09), beside the balcony sliding door, a round side table between them
  // both face the window (north), backs to the room, each turned a little toward the other
  add(smallChair(0.5, 0.52, M.fabricSage, null), 1.5, 0.78, 168);   // west chair (smaller, replaces the 0.62 x 0.66 pair; scatter cushion removed by user note 1)
  add(smallChair(0.5, 0.52, M.fabricSage, null), 2.7, 0.78, -168);  // east chair, next to the balcony sliding door
  // coffee table: the books and bowl sit on the table top
  const ct = coffeeTable(1.0, 0.55, 0.38);
  add(ct, 1.85, 2.0, 90);                                               // in the crook of the L: 0.35 from the long side, 0.25 from the arm
  { const bk = new THREE.Group(); P(bk, 0.26, 0.04, 0.19, 0, 0, 0, M.fabricNavy, 0.005); P(bk, 0.24, 0.025, 0.17, 0, 0.04, 0, M.fabricTerra, 0.005);
    P(bk, 0.2, 0.02, 0.15, 0, 0.065, 0, M.offwhite, 0.004);
    Cy(bk, 0.045, 0.06, 0.2, 0.3, 0, 0.0, M.ceramic, 18);
    Cy(bk, 0.09, 0.07, 0.012, -0.3, 0, 0.0, M.brass, 24); Cy(bk, 0.032, 0.032, 0.07, -0.3, 0.012, 0.0, M.offwhite, 16);   // tray with a candle
    add(bk, 1.85, 2.0, 90, FLOOR - 0.002 + 0.38); furnCount--; }       // table top is 0.38 above the group origin
  add(floorLamp(1.6), 0.42, 4.25);
  add(sideTable(0.18, 0.5), 2.1, 0.58);                                  // between the two window armchairs
  { const st = new THREE.Group(); Cy(st, 0.035, 0.045, 0.14, 0, 0, 0, M.ceramic, 16); Sp(st, 0.05, 0, 0.2, 0, M.leaf2);
    P(st, 0.15, 0.025, 0.11, 0.1, 0, 0.06, M.fabricTerra, 0.005); add(st, 2.1, 0.58, 0, FLOOR - 0.002 + 0.5); furnCount--; }   // on the side table top (0.5)
  const tvc = new THREE.Group();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) Cy(tvc, 0.022, 0.014, 0.1, sx * 0.85, 0, sz * 0.16, M.black, 10);
  P(tvc, 1.8, 0.34, 0.4, 0, 0.1, 0, M.oak, 0.015);
  for (const x of [-0.6, 0, 0.6]) {
    P(tvc, 0.57, 0.3, 0.012, x, 0.12, 0.2, M.oakDark, 0.004);                                      // door fronts
    P(tvc, 0.012, 0.12, 0.016, x + 0.22, 0.2, 0.214, M.brass, 0.004);                             // bar handles
  }
  P(tvc, 0.9, 0.06, 0.12, 0, 0.44, 0.08, M.black, 0.02);                                           // sound bar, in front of the TV stand
  P(tvc, 0.1, 0.012, 0.1, -0.78, 0.44, 0, M.black, 0.004);
  Cy(tvc, 0.05, 0.065, 0.2, 0.74, 0.44, 0.0, M.ceramic, 18);                                       // vase with a branch
  Cy(tvc, 0.004, 0.004, 0.45, 0.74, 0.6, 0.0, M.oakDark, 5).rotation.z = 0.15;
  P(tvc, 0.2, 0.03, 0.15, -0.65, 0.44, 0.05, M.fabricNavy, 0.005); P(tvc, 0.18, 0.025, 0.13, -0.65, 0.47, 0.05, M.fabricSand, 0.005);
  // TV standing on the unit top (0.44) on a pedestal stand, no longer wall-mounted
  P(tvc, 0.36, 0.014, 0.18, 0, 0.44, -0.1, M.steelDark, 0.005);                                    // stand base
  P(tvc, 0.07, 0.11, 0.03, 0, 0.454, -0.14, M.steelDark, 0.006);                                   // stand neck
  P(tvc, 1.47, 0.84, 0.045, 0, 0.54, -0.14, M.blackGlass, 0.01);                                   // 65 inch TV (bottom edge 0.54 above the floor)
  P(tvc, 1.44, 0.81, 0.004, 0, 0.555, -0.14 + 0.0235, M.screen, 0.002);                            // screen: 1.44 x 0.81 m = 65 inch diagonal, 16:9
  add(tvc, 3.635, 2.15, -90);
  add(plant(1.1, 0.22), 0.55, 0.47);
  add(artwork(0.9, 0.65, [0xc86b4a, 0x2f3d54, 0xd9b36a]), 0.142, 1.9, 90, 1.25);
  // curtains: north window (W01, centre x 2.09) and west window (W02, centre z 3.12), sheers behind
  add(curtains(2.0, 0.45, 2.3, M.curtainLiving, 1.1), 2.09, 0.125, 0, FLOOR);
  add(curtains(1.5, 0.4, 2.3, M.curtainLiving, 0.7, 0.015, 0.08), 0.125, 3.12, 90, FLOOR);
  // skirting boards (living / dining, inner wall faces) and wall plates
  skirting('x', 0.139, 3.835, 0.125, 1);                    // north wall
  skirting('z', 0.139, 5.635, 0.125, 1);                    // west wall
  skirting('z', 0.9, 4.655, 3.835, -1);                     // east wall (W03), past the balcony sliding door
  skirting('x', 3.955, 7.06, 4.715, 1);                     // dining, north side (under Bedroom 1)
  wallPlate(3.835, 1.15, 'W', 1.2);
  wallPlate(3.835, 1.15, 'W', 0.4, 'socket');
  wallPlate(3.1, 0.125, 'S', 0.4, 'socket');
  wallPlate(0.125, 4.95, 'E', 0.4, 'socket');

  // dining table in the south-west part, NOT against the walls: about 0.6 m free to the west wall and to the kitchen counter
  // (north face y 5.635) so the chairs can be pulled out. Table x 0.7-2.1, z 4.15-5.05. Chairs pushed in under the table.
  const DX = 1.4, DZ = 4.6;
  const dt = table(1.4, 0.9, 0.74, M.oak, M.black);
  add(dt, DX, DZ);
  for (const [x, z, r] of [[DX - 0.3, DZ - 0.28, 0], [DX + 0.3, DZ - 0.28, 0], [DX - 0.3, DZ + 0.28, 180], [DX + 0.3, DZ + 0.28, 180], [DX - 0.76, DZ, 90], [DX + 0.76, DZ, -90]]) add(chair(M.fabricDark), x, z, r);
  { const v = new THREE.Group(); Cy(v, 0.07, 0.09, 0.22, 0, 0, 0, M.ceramic, 20); Cy(v, 0.005, 0.005, 0.3, 0.01, 0.2, 0, M.leaf, 6);
    Sp(v, 0.07, 0.01, 0.52, 0, M.leaf2); add(v, DX, DZ, 0, 0.74); furnCount--; }
  add(rug(2.1, 1.5, M.rugB), DX, DZ, 0, FLOOR + 0.0007);

  const sb = new THREE.Group();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) Cy(sb, 0.015, 0.012, 0.16, sx * 0.55, 0, sz * 0.1, M.black, 8);
  P(sb, 1.2, 0.62, 0.3, 0, 0.16, 0, M.oak, 0.015);
  for (const x of [-0.3, 0.3]) P(sb, 0.55, 0.56, 0.012, x, 0.19, 0.153, M.oakDark, 0.004);
  add(sb, 4.65, 4.875, 0);
  { const v = new THREE.Group(); Cy(v, 0.06, 0.07, 0.26, 0, 0, 0, M.ceramic, 20); Sp(v, 0.09, 0.0, 0.38, 0, M.leaf2); add(v, 4.35, 4.875, 0, 0.78); furnCount--; }
  add(artwork(0.8, 0.6, [0x8c9a82, 0xcdb99a, 0x2f3d54]), 4.65, 4.731, 0, 1.2);

  // ---- Bedroom 1
  // bed headboard on the south (door) wall, west of the bedroom door (opening x 7.095-7.995); wall face y 4.595
  // bed shifted 0.2 m to the right (east) of its earlier position (x 5.5)
  add(rug(2.4, 2.0, M.rugC), 5.7, 3.4, 0, FLOOR + 0.0004);
  add(bedGroup(1.6, 2.1, M.fabricSage), 5.7, 3.54, 180);
  add(bedside(), 4.57, 4.39, 180);
  add(bedside(), 6.83, 4.39, 180);
  add(wardrobe(2.0, 0.6, 2.3, M.offwhite), 7.742, 2.55, -90);
  // dressing desk against the north wall, west of the balcony door (door opening x 5.175-6.945); its original place
  add(dressingDesk(0.9, 0.42), 4.5, 1.395, 0);
  add(dressingStool(), 4.6, 1.85, 0);
  add(artwork(1.0, 0.7, [0xb5694a, 0xcdb99a, 0x4d5258]), 5.7, 4.578, 180, 1.3);   // above the headboard
  add(bench(1.2, 0.4), 5.7, 2.2, 0);                                                // bench at the foot of the bed
  { const th = new THREE.Group(); P(th, 0.7, 0.04, 0.28, 0, 0, 0, M.fabricTerra, 0.015); P(th, 0.7, 0.03, 0.2, 0, 0.04, 0.02, M.fabricSand, 0.012);
    add(th, 5.7, 2.2, 0, FLOOR - 0.002 + 0.36); furnCount--; }                          // folded on the bench seat
  // balcony curtain (door x 5.175-6.945, centre 6.06) with a sheer behind
  // only the east panel: the west one would hang into the dressing desk (desk right edge x 4.95)
  add(curtains(2.7, 0.45, 2.35, M.curtainBed, 1.8, 0.015, 0.1, [1]), 6.06, 1.175, 0, FLOOR);
  skirting('x', 3.955, 5.175, 1.175, 1);                    // north wall, either side of the balcony door
  skirting('x', 6.945, 8.045, 1.175, 1);
  skirting('z', 1.175, 4.595, 3.955, 1);                    // west wall
  skirting('z', 1.175, 1.55, 8.045, -1);                    // east wall, either side of the wardrobe
  skirting('z', 3.55, 4.595, 8.045, -1);
  skirting('x', 3.955, 7.095, 4.595, -1);                   // south wall, up to the door
  wallPlate(6.9, 4.595, 'N', 1.2);
  wallPlate(4.15, 4.595, 'N', 0.4, 'socket');

  // ---- Bedroom 2
  // sofa on the east wall facing west; storage unit on the south wall (the wall to the bathroom, face y 3.775) facing north; rug kept
  add(rug(2.5, 2.0, M.rugA), 10.4, 2.3, 0, FLOOR + 0.0004);
  add(sofa(1.9, 0.9, 2, M.fabricSage, M.fabricTerra), 11.435, 1.9, -90);
  { const sto = new THREE.Group(); cabinet(sto, 1.6, 0.45, 1.1, 4); add(sto, 10.6, 3.55, 180); }

  // ---- Bathroom
  // shower cabin in the north-east corner (replaces the bath): single sided, one fixed glass panel on the room side, walls on the other sides
  add(showerCabin(0.9, 0.9), 11.43, 4.345, 0);
  const van = new THREE.Group();
  P(van, 0.8, 0.8, 0.5, 0, 0.0, 0, M.oak, 0.02);
  P(van, 0.84, 0.04, 0.54, 0, 0.8, 0, M.ceramic, 0.015);
  P(van, 0.5, 0.014, 0.36, 0, 0.84, 0.0, M.water, 0.006);
  Cy(van, 0.014, 0.014, 0.16, 0, 0.84, -0.17, M.steel, 12);
  P(van, 0.012, 0.012, 0.1, 0, 0.98, -0.12, M.steel, 0.004);
  for (const x of [-0.2, 0.2]) P(van, 0.36, 0.7, 0.012, x, 0.04, 0.256, M.oakDark, 0.004);
  add(van, 9.85, 4.145, 0);                       // vanity + basin, north wall next to the west wall, front faces south into the room
  const mir = new THREE.Group();
  P(mir, 0.7, 0.9, 0.02, 0, 0, 0, M.mirror, 0.006);
  add(mir, 9.85, 3.895 + 0.0112, 0, 1.15); furnCount--;
  const wc = new THREE.Group();
  P(wc, 0.4, 0.4, 0.2, 0, 0.0, -0.25, M.ceramic, 0.04);       // cistern
  P(wc, 0.38, 0.4, 0.5, 0, 0, 0.1, M.ceramic, 0.12);          // bowl
  P(wc, 0.34, 0.03, 0.44, 0, 0.4, 0.1, M.white, 0.012);       // seat
  P(wc, 0.08, 0.02, 0.05, 0, 0.8, -0.25, M.steel, 0.006);
  add(wc, 11.535, 5.32, -90);                     // toilet on the east wall (next to the south wall), facing west toward the door
  add(rug(0.8, 0.5, M.rugB), 10.5, 4.95, 0, FLOOR + 0.0004);

  // ---- Corridor
  add(rug(1.7, 0.7, M.rugB), 8.2, 5.3, 0, FLOOR + 0.0004);

  // ---- Balcony
  add(table(0.7, 0.7, 0.72, M.oak, M.black, true), 6.0, 0.25);
  add(chair(M.fabricSage), 5.45, 0.35, 90);
  add(chair(M.fabricSage), 6.55, 0.35, -90);
  for (const x of [4.5, 7.5]) {
    const pl = new THREE.Group();
    P(pl, 0.8, 0.4, 0.3, 0, 0, 0, M.pot, 0.05);
    for (let i = 0; i < 4; i++) Sp(pl, 0.17, -0.27 + i * 0.18, 0.55, 0, i % 2 ? M.leaf : M.leaf2);
    add(pl, x, -0.02);
  }
}

// ---------------------------------------------------------------------------------------------
// Lamps (flush ceiling lights, pendant, warm point lights)
// ---------------------------------------------------------------------------------------------
function buildLamps() {
  const L = G.lamps;
  const flush = (x, z) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.02, 28), lampMat());
    m.position.set(x, H - 0.045 - 0.01, z);
    L.add(m);
  };
  const light = (x, y, z, intensity = 3.2) => {
    const pl = new THREE.PointLight(0xffd29a, intensity, 0, 2);
    pl.position.set(x, y, z);
    L.add(pl);
    pointLights.push(pl);
  };
  for (const [x, z] of [[1.9, 2.5], [5.4, 5.2], [8.15, 5.265], [6.0, 2.9], [10.2, 2.0], [10.6, 4.85], [2.4, 6.85], [4.1, 6.85]]) {
    flush(x, z);
    light(x, H - 0.35, z);
  }
  // pendant over the dining table
  const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, H - 0.05 - 1.75, 6), M.black);
  const PX = 1.4, PZ = 4.6;                                 // over the dining table (south-west part)
  cord.position.set(PX, (H - 0.05 + 1.75) / 2, PZ);
  const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.3, 0.26, 36, 1, true), std(0xe9e2d4, 0.7, 0, { side: THREE.DoubleSide }));
  shade.position.set(PX, 1.62, PZ);
  shade.castShadow = true;
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.06, 16, 12), lampMat());
  bulb.position.set(PX, 1.56, PZ);
  L.add(cord, shade, bulb);
  light(PX, 1.5, PZ, 2.4);
  for (const l of pointLights) l.castShadow = false;
}

// ---------------------------------------------------------------------------------------------
// UI: views, toggles, sun, checks
// ---------------------------------------------------------------------------------------------
const VIEWS = [
  { name: 'Exterior', pos: [-8.5, 7.5, 16.5], tgt: [6, 1.2, 4], roof: true, ceil: true },
  { name: 'Cutaway', pos: [-2.5, 13, 14.5], tgt: [6, 0.4, 3.9], roof: false, ceil: false },
  { name: 'Plan', pos: [6.1, 24, 4.9], tgt: [6.1, 0, 3.9], roof: false, ceil: false },
  { name: 'Living', pos: [3.55, 1.6, 5.4], tgt: [0.9, 0.95, 1.9], roof: true, ceil: true },
  { name: 'Kitchen', pos: [4.7, 1.6, 6.15], tgt: [0.4, 0.9, 7.0], roof: true, ceil: true },
  { name: 'Bed 1', pos: [7.45, 1.6, 1.55], tgt: [4.4, 0.7, 3.1], roof: true, ceil: true },
  { name: 'Bed 2', pos: [8.5, 1.65, 0.65], tgt: [11.2, 0.7, 2.7], roof: true, ceil: true },
  { name: 'Bath', pos: [11.8, 2.35, 3.98], tgt: [10.0, 0.55, 5.1], roof: true, ceil: true },
];
let tween = null;
function cancelTween() { tween = null; }

function setVis(key, on, inputId) {
  G[key].visible = on;
  if (inputId) $(inputId).checked = on;
  refreshShadows();
}
function goView(i, instant = false) {
  const v = VIEWS[i]; if (!v) return;
  setVis('roof', v.roof, 't-roof'); setVis('ceil', v.ceil, 't-ceil');
  const toP = new THREE.Vector3(...v.pos), toT = new THREE.Vector3(...v.tgt);
  if (instant) { camera.position.copy(toP); controls.target.copy(toT); tween = null; return; }
  tween = { t: 0, fp: camera.position.clone(), ft: controls.target.clone(), tp: toP, tt: toT };
}

function setupUI(info, plan) {
  const vbox = $('views');
  VIEWS.forEach((v, i) => {
    const b = document.createElement('button');
    b.textContent = `${i + 1} ${v.name}`;
    b.addEventListener('click', () => goView(i));
    vbox.appendChild(b);
  });
  const bind = (id, key) => $(id).addEventListener('change', (e) => setVis(key, e.target.checked));
  bind('t-roof', 'roof'); bind('t-ceil', 'ceil'); bind('t-furn', 'furn'); bind('t-lamps', 'lamps');
  $('t-lamps').addEventListener('change', (e) => {
    for (const m of lampMats) m.emissiveIntensity = e.target.checked ? 2.2 : 0;
    for (const l of pointLights) l.visible = e.target.checked;
  });
  // small screens: the panel is a pop-over opened with the Menu button, and closes after you pick something
  const hud = $('hud');
  document.body.classList.add('has-menu');
  $('menu-btn').addEventListener('click', () => hud.classList.toggle('open'));
  // desktop: hide the panel to see the house, bring it back with Show panel or H
  const setHudHidden = (on) => document.body.classList.toggle('hud-hidden', on);
  $('hud-hide').addEventListener('click', () => setHudHidden(true));
  $('hud-show').addEventListener('click', () => setHudHidden(false));
  hud.addEventListener('click', (e) => {
    if (window.innerWidth <= 640 && e.target.closest('#views button, #pov-btn')) hud.classList.remove('open');
  });
  const safePov = (on) => {
    try { setPov(on); }
    catch (err) {
      console.error(err);
      const b = document.createElement('div');
      b.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;z-index:99;padding:8px 12px;background:#5a1d12;color:#ffd7c9;border-radius:8px;font:12px/1.4 system-ui';
      b.textContent = 'Walk mode error: ' + (err && err.message ? err.message : err) + ' (' + navigator.userAgent.slice(-60) + ')';
      document.body.appendChild(b);
      pov.on = false; controls.enabled = true; document.body.classList.remove('pov');
    }
  };
  $('pov-btn').addEventListener('click', () => safePov(!pov.on));
  $('pov-exit').addEventListener('click', () => safePov(false));
  setupStick();
  const sunInputs = () => setSun(+$('s-az').value, +$('s-el').value, false);
  $('s-az').addEventListener('input', sunInputs);
  $('s-el').addEventListener('input', sunInputs);
  $('s-az').addEventListener('change', () => bakeEnvironment());
  $('s-el').addEventListener('change', () => bakeEnvironment());

  window.addEventListener('keydown', (e) => {
    if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'checkbox' && e.target.type !== 'range') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'p') return setPov(!pov.on);
    if (k === 'escape' && pov.on) return setPov(false);
    if (k >= '1' && k <= '8') {
      if (pov.on) { if (+k >= 4) { const v = VIEWS[+k - 1]; povPlace(v.pos[0], v.pos[2], v.tgt[0], v.tgt[2], v.tgt[1]); } }
      else goView(+k - 1);
    }
    const flip = (id) => { const el = $(id); el.checked = !el.checked; el.dispatchEvent(new Event('change')); };
    if (k === 'r') flip('t-roof');
    if (k === 'c') flip('t-ceil');
    if (k === 'f') flip('t-furn');
    if (k === 'l') flip('t-lamps');
    if (k === 'h') setHudHidden(!document.body.classList.contains('hud-hidden'));
  });

  runChecks(info, plan);
}

function runChecks(info, plan) {
  const out = $('checks');
  const rect = (name) => (plan.rooms.find((r) => r.name.startsWith(name)) || {}).rect;
  const wd = (r) => r[2] - r[0], dp = (r) => r[3] - r[1];
  const fx = Object.fromEntries((plan.kitchen_fixtures || []).map((f) => [f.id, f]));
  const mesh = (name) => info.floorMeshes[Object.keys(info.floorMeshes).find((k) => k.startsWith(name))];
  const measure = (name, axis) => {
    const m = mesh(name); if (!m) return NaN;
    const b = new THREE.Box3().setFromObject(m);
    return axis === 'x' ? b.max.x - b.min.x : b.max.z - b.min.z;
  };
  const dr = plan.dimensions_read || [];
  const rows = [
    ['Living / Dining width', dr[0], measure('Living', 'x')],
    ['Living / Dining depth', dr[1], measure('Living', 'z')],
    ['Bedroom 1 width', dr[2], measure('Bedroom 1', 'x')],
    ['Bedroom 1 depth', dr[3], measure('Bedroom 1', 'z')],
    ['Bedroom 2 width', dr[4], measure('Bedroom 2', 'x')],
    ['Bedroom 2 depth', dr[5], measure('Bedroom 2', 'z')],
    ['Bathroom width', dr[6], measure('Bathroom', 'x')],
    ['Bathroom depth', dr[7], measure('Bathroom', 'z')],
    ['Corridor depth', dr[8], measure('Corridor', 'z')],
    ['Kitchen counter run', dr[9], (fx.K01 && fx.K06) ? fx.K01.rect[2] - fx.K06.rect[0] : NaN],
    ['Kitchen depth', dr[10], measure('Kitchen', 'z')],
  ];
  const bad = [];
  let okCount = 0;
  for (const [label, d, got] of rows) {
    if (!d || !isFinite(got)) { bad.push(`${label}: could not be measured`); continue; }
    if (Math.abs(d.english - got) <= 0.0015) okCount++;
    else bad.push(`${label}: written ${d.english.toFixed(2)}, drawn ${got.toFixed(3)} (diff ${(got - d.english).toFixed(3)} m)`);
  }
  // wall envelope from plan.json (centre lines +/- half thickness); window frames and columns are excluded
  const W = info.maxX - info.minX, D = info.maxZ - info.minZ;
  const ov = plan.meta && plan.meta.overall_size;
  const info2 = [];
  if (ov) {
    const dx = W - ov.width_m, dz = D - ov.depth_m;
    const txt = `Wall extents ${W.toFixed(3)} x ${D.toFixed(3)} m vs meta overall ${ov.width_m} x ${ov.depth_m} (diff ${dx.toFixed(3)} / ${dz.toFixed(3)} m). Drawn as in plan.json - not adjusted.`;
    (Math.abs(dx) > 0.01 || Math.abs(dz) > 0.01 ? bad : info2).push(txt);
  }
  const est = (plan.estimated_items || []).length;
  let html = '';
  html += bad.length ? `<div class="warn">${okCount} of ${rows.length} written dimensions match the drawn sizes (1.5 mm tolerance).</div>`
    : `<div class="ok">All ${okCount} written dimensions match the drawn clear sizes (1.5 mm).</div>`;
  if (bad.length) html += `<details open><summary>${bad.length} to review</summary><ul>${bad.map((s) => `<li class="warn">${s}</li>`).join('')}</ul></details>`;
  html += `<details><summary>Not in plan.json (assumed)</summary><ul>
    <li>Storey height ${ASSUME.wallH.toFixed(2)} m (only sills and heads are written)</li>
    <li>Balcony north wall W04 drawn as a ${ASSUME.parapetH.toFixed(1)} m parapet</li>
    <li>Roof slab ${ASSUME.roofT.toFixed(2)} m thick, ${ASSUME.roofOver.toFixed(1)} m overhang; ceilings ${ASSUME.ceilT * 1000} mm</li>
    <li>Furniture is a generic Modern layout - the plan lists none except kitchen_fixtures</li>
    <li>Tile / marble / wood colours and board sizes; stairs drawn flat (step direction unclear)</li>
    <li>Four small floor patches close gaps between room rectangles (W03 line, entrance strip, kitchen open side, 5 mm at the kitchen south wall)</li>
    <li>Sun direction is a lighting choice; plan.json has no compass bearing</li></ul></details>`;
  html += `<details><summary>Built</summary><ul>
    <li>${stats.wallPieces} wall pieces, ${stats.windows} windows, ${stats.doors} swing doors, ${stats.sliding} sliding, ${stats.arches} arch</li>
    <li>${stats.floors} floor slabs, ${stats.ceilings} ceilings, ${furnCount} furniture items</li>
    <li>${est} items marked estimated in plan.json</li>${info2.map((s) => `<li>${s}</li>`).join('')}</ul></details>`;
  out.innerHTML = html;
  if (warnings.length) out.innerHTML += `<div class="warn">${warnings.join('<br>')}</div>`;
}

// ---------------------------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------------------------
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

let lastT = performance.now();
function frame() {
  const now = performance.now();
  const dt = Math.min((now - lastT) / 1000, 0.1);
  lastT = now;
  if (tween) {
    tween.t = Math.min(1, tween.t + dt / 0.9);
    const k = tween.t * tween.t * (3 - 2 * tween.t);
    camera.position.lerpVectors(tween.fp, tween.tp, k);
    controls.target.lerpVectors(tween.ft, tween.tt, k);
    if (tween.t >= 1) tween = null;
  }
  if (pov.on) povMove(dt);
  else { applyMovement(dt); controls.update(); }
  renderer.render(scene, camera);
  if (notes) notes.update();
  requestAnimationFrame(frame);
}
let notes = null;
// fly the orbit camera to a saved spot (used by the Notes list)
function flyTo(pos, tgt, roof, ceil) {
  setVis('roof', roof, 't-roof'); setVis('ceil', ceil, 't-ceil');
  tween = { t: 0, fp: camera.position.clone(), ft: controls.target.clone(), tp: new THREE.Vector3(...pos), tt: new THREE.Vector3(...tgt) };
}

async function main() {
  buildTextures();
  setSun(245, 11, false);
  bakeEnvironment();

  let plan;
  try {
    const res = await fetch('../plan/plan.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    plan = await res.json();
  } catch (err) {
    fail(`Could not load <code>../plan/plan.json</code> (${err.message}).<br>
      Browsers block <code>fetch</code> on <code>file://</code>. Start the local server from the project root
      (<code>tools/_serve_viewer.ps1</code>) and open <code>http://localhost:8766/viewer/</code>.`);
    frame();
    return;
  }

  let info;
  try {
    info = build(plan);
  } catch (err) {
    console.error(err);
    fail('Building the model failed: <code>' + err.message + '</code> (see the browser console).');
    frame();
    return;
  }
  setupUI(info, plan);
  goView(1, true);
  refreshShadows();
  try { notes = initNotes({ scene, camera, controls, renderer, canvas, G, plan, pov, flyTo }); }
  catch (err) { console.error('Notes failed to start', err); }
  statusEl.className = 'done';
  frame();
}

main();

// small hook for debugging from the console
window.__house = { scene, camera, controls, renderer, goView, G, OBST, setPov, povPlace, pov };
