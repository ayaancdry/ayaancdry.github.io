import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const root = document.getElementById("scene3d");
const canvasWrap = root.querySelector(".scene-canvas");
const steps = Array.from(root.querySelectorAll(".scene-step"));
const capEl = root.querySelector(".scene-cap");
const playBtn = root.querySelector(".scene-play");
const loadEl = root.querySelector(".scene-loading");
const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const ease = (x) => { x = clamp01(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const seg = (t, a, b) => ease((t - a) / (b - a));
const lerp = (a, b, k) => a + (b - a) * k;
const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

function turbo(x) {
  x = clamp01(x);
  const r = 0.13572138 + x * (4.6153926 + x * (-42.66032258 + x * (132.13108234 + x * (-152.94239396 + x * 59.28637943))));
  const g = 0.09140261 + x * (2.19418839 + x * (4.84296658 + x * (-14.18503333 + x * (4.27729857 + x * 2.82956604))));
  const b = 0.1066733 + x * (12.64194608 + x * (-60.58204836 + x * (110.36276771 + x * (-89.90310912 + x * 27.34824973))));
  return [clamp01(r), clamp01(g), clamp01(b)];
}

async function fetchBuf(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(url + ": HTTP " + res.status);
  let buf = await res.arrayBuffer();
  const h = new Uint8Array(buf, 0, 2);
  if (h[0] === 0x1f && h[1] === 0x8b) {
    buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  }
  return buf;
}

async function loadPoints(url) {
  const buf = await fetchBuf(url);
  const n = new DataView(buf).getUint32(0, true);
  const q = new Int16Array(buf, 4, n * 3);
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n * 3; i++) pos[i] = q[i] / 100;
  return { n, pos };
}

async function loadMesh(geoUrl, clsUrl) {
  const [buf, cls] = await Promise.all([fetchBuf(geoUrl), fetchBuf(clsUrl)]);
  const dv = new DataView(buf);
  const nV = dv.getUint32(0, true), nF = dv.getUint32(4, true);
  const lo = [0, 1, 2].map((i) => dv.getFloat32(8 + 4 * i, true));
  const st = [0, 1, 2].map((i) => dv.getFloat32(20 + 4 * i, true));
  const q = new Uint16Array(buf, 32, nV * 3);
  const pos = new Float32Array(nV * 3);
  for (let i = 0; i < nV * 3; i += 3) {
    pos[i] = lo[0] + q[i] * st[0]; pos[i + 1] = lo[1] + q[i + 1] * st[1]; pos[i + 2] = lo[2] + q[i + 2] * st[2];
  }
  let off = 32 + nV * 6; off += (4 - (off % 4)) % 4;
  const idx = new Uint32Array(buf.slice(off, off + nF * 12));
  const lut = ["#4a4d55", "#3f9b3a", "#3360d4", "#d4483f"].map((h) => new THREE.Color(h));
  const codes = new Uint8Array(cls);
  const col = new Float32Array(nV * 3);
  for (let i = 0; i < nV; i++) { const c = lut[codes[i]] || lut[0]; col[3 * i] = c.r; col[3 * i + 1] = c.g; col[3 * i + 2] = c.b; }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  g.computeBoundingBox();
  return g;
}

async function loadEsdf(url) {
  const buf = await fetchBuf(url);
  const u = new Uint32Array(buf, 0, 4);
  const f = new Float32Array(buf, 16, 5);
  const [W, H, nP] = u, [x0, y0, res, z, maxd] = f;
  const d = new Uint8Array(buf, 36, W * H);
  const p = new Float32Array(buf.slice(36 + W * H, 36 + W * H + nP * 8));
  return { W, H, nP, x0, y0, res, z, maxd, d, path: p };
}

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.localClippingEnabled = true;
canvasWrap.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 600);
camera.up.set(0, 0, 1);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.autoRotate = !reduced;
controls.autoRotateSpeed = 0.35;
controls.enableZoom = false;
controls.maxPolarAngle = Math.PI * 0.49;

scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(-4, -6, 10);
scene.add(sun);

let camScale = 1;
function resize() {
  const w = canvasWrap.clientWidth, h = canvasWrap.clientHeight;
  camScale = Math.max(1, Math.pow(1.9 / (w / h), 0.85));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(canvasWrap);
resize();

const outdoor = new THREE.Group();
const indoor = new THREE.Group();
scene.add(outdoor, indoor);

const [scan, map, roomGeo, esdf] = await Promise.all([
  loadPoints("assets/hero/scan.bin.gz"),
  loadPoints("assets/hero/map.bin.gz"),
  loadMesh("assets/hero/room.geo.gz", "assets/hero/room.cls.gz"),
  loadEsdf("assets/hero/esdf.bin.gz"),
]);
loadEl.hidden = true;

const scanZ = []; for (let i = 2; i < scan.pos.length; i += 3) scanZ.push(scan.pos[i]);
scanZ.sort((a, b) => a - b);
const zLo = scanZ[(scanZ.length * 0.02) | 0], zHi = scanZ[(scanZ.length * 0.98) | 0];
const scanCol = new Float32Array(scan.n * 3);
const tmpC = new THREE.Color();
for (let i = 0; i < scan.n; i++) {
  const [r, g, b] = turbo(0.12 + 0.8 * clamp01((scan.pos[3 * i + 2] - zLo) / (zHi - zLo)));
  tmpC.setRGB(r, g, b, THREE.SRGBColorSpace);
  scanCol[3 * i] = tmpC.r; scanCol[3 * i + 1] = tmpC.g; scanCol[3 * i + 2] = tmpC.b;
}
const NSLICE = 15;
const scanBase = scan.pos.slice();
const scanSliced = scan.pos.slice();
for (let i = 2; i < scanSliced.length; i += 3) {
  const k = Math.min(NSLICE - 1, Math.max(0, Math.floor(((scanBase[i] - zLo) / (zHi - zLo)) * NSLICE)));
  scanSliced[i] = zLo + (k + 0.5) * ((zHi - zLo) / NSLICE);
}
const scanGeo = new THREE.BufferGeometry();
scanGeo.setAttribute("position", new THREE.BufferAttribute(scan.pos, 3));
scanGeo.setAttribute("color", new THREE.BufferAttribute(scanCol, 3));
const scanMat = new THREE.PointsMaterial({ size: 0.22, vertexColors: true, transparent: true });
const scanPts = new THREE.Points(scanGeo, scanMat);
outdoor.add(scanPts);

const mapGeo = new THREE.BufferGeometry();
mapGeo.setAttribute("position", new THREE.BufferAttribute(map.pos, 3));
const mapMat = new THREE.PointsMaterial({ size: 0.2, transparent: true, opacity: 0, depthWrite: false });
const mapPts = new THREE.Points(mapGeo, mapMat);
const mapHolder = new THREE.Group();
mapHolder.add(mapPts);
outdoor.add(mapHolder);

const planes = new THREE.Group();
const planeMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
const edgeMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
const sqGeo = new THREE.PlaneGeometry(52, 52);
const sqEdge = new THREE.EdgesGeometry(sqGeo);
for (let k = 0; k < NSLICE; k++) {
  const z = zLo + (k + 0.5) * ((zHi - zLo) / NSLICE);
  const m = new THREE.Mesh(sqGeo, planeMat); m.position.z = z;
  const e = new THREE.LineSegments(sqEdge, edgeMat); e.position.z = z;
  planes.add(m, e);
}
outdoor.add(planes);

const marker = new THREE.Group();
const cone = new THREE.Mesh(new THREE.ConeGeometry(1.3, 3.6, 24), new THREE.MeshStandardMaterial({ roughness: 0.4 }));
cone.rotation.z = -Math.PI / 2;
const ring = new THREE.Mesh(new THREE.RingGeometry(2.4, 2.9, 48), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true }));
marker.add(cone, ring);
marker.position.z = zHi + 1.5;
marker.scale.setScalar(0.001);
outdoor.add(marker);

const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
const roomMat = new THREE.MeshStandardMaterial({
  vertexColors: true, roughness: 0.85, metalness: 0, side: THREE.DoubleSide,
  transparent: true, opacity: 0, clippingPlanes: [clipPlane],
});
const room = new THREE.Mesh(roomGeo, roomMat);
indoor.add(room);
const bb = roomGeo.boundingBox;
const roomC = bb.getCenter(new THREE.Vector3());
const floorZ = esdf.z - 1.0;

const rgba = new Uint8Array(esdf.W * esdf.H * 4);
for (let i = 0; i < esdf.W * esdf.H; i++) {
  const v = esdf.d[i];
  if (v === 255) { rgba[4 * i + 3] = 0; continue; }
  const [r, g, b] = turbo(v / 254);
  rgba[4 * i] = r * 255; rgba[4 * i + 1] = g * 255; rgba[4 * i + 2] = b * 255; rgba[4 * i + 3] = 235;
}
const tex = new THREE.DataTexture(rgba, esdf.W, esdf.H, THREE.RGBAFormat);
tex.colorSpace = THREE.SRGBColorSpace;
tex.magFilter = THREE.LinearFilter;
tex.needsUpdate = true;
const esdfMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, depthTest: false });
const esdfPlane = new THREE.Mesh(new THREE.PlaneGeometry(esdf.W * esdf.res, esdf.H * esdf.res), esdfMat);
esdfPlane.position.set(esdf.x0 + (esdf.W * esdf.res) / 2, esdf.y0 + (esdf.H * esdf.res) / 2, esdf.z);
esdfPlane.renderOrder = 5;
indoor.add(esdfPlane);

const pathPts = [];
for (let i = 0; i < esdf.nP; i++) pathPts.push(new THREE.Vector3(esdf.path[2 * i], esdf.path[2 * i + 1], esdf.z + 0.03));
const curve = new THREE.CatmullRomCurve3(pathPts);
const curvePts = curve.getPoints(200);
const pathGeo = new THREE.BufferGeometry().setFromPoints(curvePts);
const pathMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, depthTest: false });
const pathLine = new THREE.Line(pathGeo, pathMat);
pathGeo.setDrawRange(0, 0);
indoor.add(pathLine);
const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 200, 0.035, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthTest: false }));
pathLine.renderOrder = tube.renderOrder = 6;
indoor.add(tube);
const drone = new THREE.Mesh(new THREE.SphereGeometry(0.13, 20, 16), new THREE.MeshStandardMaterial({ emissive: 0xffffff, emissiveIntensity: 0.6, depthTest: false }));
drone.renderOrder = 7;
drone.visible = false;
indoor.add(drone);

function applyTheme() {
  const accent = new THREE.Color(cssVar("--accent") || "#0b7a75");
  const faint = new THREE.Color(cssVar("--ink-faint") || "#5d7078");
  mapMat.color.copy(faint);
  planeMat.color.copy(accent);
  edgeMat.color.copy(accent);
  cone.material.color.copy(accent);
  ring.material.color.copy(accent);
  drone.material.color.copy(accent);
  drone.material.emissive.copy(accent);
  const dark = document.documentElement.getAttribute("data-theme") === "dark";
  pathMat.color.set(dark ? 0xffffff : 0x10222a);
  tube.material.color.set(dark ? 0xffffff : 0x10222a);
}
applyTheme();
new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

const OUT_VIEW = { pos: new THREE.Vector3(-38, -46, 34), tgt: new THREE.Vector3(0, 0, -1) };
const IN_VIEW = { pos: roomC.clone().add(new THREE.Vector3(-6.2, -8.0, 8.6)), tgt: roomC.clone().setZ(floorZ + 0.2) };
const ROOM_TOP = 1.35;
const vpos = (v) => v.pos.clone().sub(v.tgt).multiplyScalar(camScale).add(v.tgt);
const MAP_OFF = { x: 9, y: -6, yaw: 0.45 };

const STAGES = [
  {
    dur: 6, view: OUT_VIEW,
    cap: ["Sense", "A single LiDAR sweep",
      "One Velodyne scan from the NCLT dataset, swept in by azimuth and coloured by height.", null],
    update(t) {
      outdoor.visible = true; indoor.visible = false;
      scanMat.opacity = 1; mapMat.opacity = 0; planeMat.opacity = 0; edgeMat.opacity = 0; marker.scale.setScalar(0.001);
      setSlice(0);
      scanGeo.setDrawRange(0, Math.floor(scan.n * seg(t, 0.2, 2.8)));
    },
  },
  {
    dur: 8, view: OUT_VIEW,
    cap: ["Localize · MB-Loc", "Where is the robot on the map?",
      "The scan is split into 15 horizontal bird's-eye-view planes; MB-Loc regresses scene coordinates and recovers the pose against the map.",
      ["Paper", "https://arxiv.org/abs/2606.08744"]],
    update(t) {
      outdoor.visible = true; indoor.visible = false;
      scanGeo.setDrawRange(0, scan.n);
      scanMat.opacity = 1;
      const sl = seg(t, 0.2, 1.4) * (1 - seg(t, 5.0, 6.0));
      setSlice(sl);
      planeMat.opacity = 0.012 * sl; edgeMat.opacity = 0.55 * sl;
      mapMat.opacity = 0.55 * seg(t, 1.4, 2.4);
      const a = 1 - seg(t, 2.4, 4.6);
      mapHolder.position.set(MAP_OFF.x * a, MAP_OFF.y * a, 0);
      mapHolder.rotation.z = MAP_OFF.yaw * a;
      const m = seg(t, 4.6, 5.4);
      marker.scale.setScalar(Math.max(0.001, m));
    },
  },
  {
    dur: 7, view: IN_VIEW,
    cap: ["Map · SHIFT", "Integrate surfaces, fast",
      "A TSDF mesh from SHIFT, coloured by surface class: flat, curved and edge. Flat regions are what SHIFT compresses into super-rays.",
      ["Project page", "https://ayaancdry.github.io/shift-tsdf/"]],
    update(t) {
      outdoor.visible = false; indoor.visible = true;
      roomMat.opacity = seg(t, 0, 0.6); roomMat.depthWrite = true;
      clipPlane.constant = lerp(floorZ - 0.05, ROOM_TOP, seg(t, 0.3, 3.6));
      esdfMat.opacity = 0; pathGeo.setDrawRange(0, 0); tube.material.opacity = 0; drone.visible = false;
    },
  },
  {
    dur: 9, view: IN_VIEW,
    cap: ["Plan · ESDF", "Plan through free space",
      "A Euclidean distance-field slice computed from the mesh, with a clearance-aware path through it (warmer = farther from obstacles).",
      ["Project page", "https://ayaancdry.github.io/shift-tsdf/"]],
    update(t) {
      outdoor.visible = false; indoor.visible = true;
      roomMat.opacity = lerp(1, 0.45, seg(t, 0.6, 1.6));
      roomMat.depthWrite = roomMat.opacity > 0.99;
      clipPlane.constant = lerp(ROOM_TOP, esdf.z + 0.05, seg(t, 0, 1.2));
      esdfMat.opacity = seg(t, 1.0, 2.0);
      const p = seg(t, 2.0, 4.6);
      pathGeo.setDrawRange(0, Math.floor(curvePts.length * p));
      tube.material.opacity = p > 0.999 ? 1 : 0;
      drone.visible = t > 2.0;
      if (drone.visible) {
        const u = t < 4.6 ? p : ((t - 4.6) / 4) % 1;
        drone.position.copy(curve.getPointAt(Math.min(0.999, u)));
        drone.position.z += 0.15;
      }
    },
  },
];

let sliceNow = -1;
function setSlice(k) {
  if (Math.abs(k - sliceNow) < 1e-3) return;
  sliceNow = k;
  const p = scanGeo.attributes.position.array;
  for (let i = 2; i < p.length; i += 3) p[i] = lerp(scanBase[i], scanSliced[i], k);
  scanGeo.attributes.position.needsUpdate = true;
}

let stage = 0, stageT = reduced ? 99 : 0, autoplay = !reduced;
let camFrom = null, camT = 1;

function setCaption(i) {
  const [eyebrow, title, desc, link] = STAGES[i].cap;
  capEl.innerHTML =
    `<p class="scene-eyebrow">${eyebrow}</p><h3>${title}</h3><p>${desc}</p>` +
    (link ? `<a href="${link[1]}" target="_blank" rel="noopener noreferrer">${link[0]} ↗</a>` : "");
  steps.forEach((s, j) => s.classList.toggle("active", j === i));
}

function go(i, user) {
  const prevView = STAGES[stage].view;
  stage = (i + STAGES.length) % STAGES.length;
  stageT = reduced ? 99 : 0;
  if (STAGES[stage].view !== prevView || user) {
    camFrom = { pos: camera.position.clone(), tgt: controls.target.clone() };
    camT = 0;
  }
  if (user) setAutoplay(false);
  setCaption(stage);
}

function setAutoplay(on) {
  autoplay = on;
  playBtn.textContent = on ? "❚❚ Pause" : "▶ Play";
  playBtn.setAttribute("aria-pressed", String(on));
}

steps.forEach((s, i) => s.addEventListener("click", () => go(i, true)));
playBtn.addEventListener("click", () => setAutoplay(!autoplay));
renderer.domElement.addEventListener("pointerdown", () => { camT = 1; });

camera.position.copy(vpos(OUT_VIEW));
controls.target.copy(OUT_VIEW.tgt);
setCaption(0);
setAutoplay(autoplay);
const qs = new URLSearchParams(location.search).get("stage");
if (qs !== null && STAGES[+qs]) {
  go(+qs, true);
  camT = 1; camera.position.copy(vpos(STAGES[stage].view)); controls.target.copy(STAGES[stage].view.tgt);
  const st = new URLSearchParams(location.search).get("t");
  if (st !== null) stageT = +st;
}

let visible = true;
new IntersectionObserver((e) => { visible = e[0].isIntersecting; }).observe(root);

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  if (!visible) return;
  stageT += dt;
  if (autoplay && stageT > STAGES[stage].dur) go(stage + 1, false);
  STAGES[stage].update(stageT);

  if (camT < 1) {
    camT = Math.min(1, camT + dt / 1.6);
    const k = ease(camT), v = STAGES[stage].view;
    camera.position.lerpVectors(camFrom.pos, vpos(v), k);
    controls.target.lerpVectors(camFrom.tgt, v.tgt, k);
  }
  controls.update();
  renderer.render(scene, camera);
});
