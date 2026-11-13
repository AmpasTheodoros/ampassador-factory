/**
 * The fixed, reviewed page of the `three_cinematic` renderer. It is the ONLY code that runs in the render browser for a
 * Cinematic 3D film: a person's or a model's input reaches it solely as JSON data (window.FILM, written by the
 * renderer), and every piece of text is drawn with canvas fillText, never parsed as HTML or code. The page loads three.js
 * from the render folder (a pinned, hash-checked copy) and nothing from the network.
 *
 * Contract with the renderer: window.ready, window.total, window.renderAt(t, n) draws the frame at time t with n
 * sub-frames, window.heapMb() for the memory guard. Every frame is a pure function of t: no clocks, no Math.random(),
 * nothing carried over from the previous frame, so any frame renders alone and identically (the seek test checks it).
 *
 * Kept free of backticks and dollar-brace so it can live in a String.raw literal.
 */
export const CINEMATIC_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>film</title><link rel="icon" href="data:,">
<script type="importmap">{"imports":{"three":"./three/three.module.js"}}</script>
<style>html,body{margin:0;background:#000;overflow:hidden}#stage{display:block}</style>
</head><body><canvas id="stage"></canvas>
<script src="film-data.js"></script>
<script type="module" src="film.js"></script>
</body></html>`;

export const CINEMATIC_RUNTIME = String.raw`
import * as THREE from 'three';
const F = window.FILM;
const RW = Math.round(F.W * F.scale), RH = Math.round(F.H * F.scale);
const U = Math.min(RW, RH) / 1080;                     // overlay unit: 1 px at 1080 on the short side
const SHUTTER = 0.5 / F.fps;                          // 180-degree shutter

// ------------------------------------------------------------------ helpers (pure)
const clamp = (x, a, b) => Math.min(b === undefined ? 1 : b, Math.max(a === undefined ? 0 : a, x));
const lerp = (a, b, k) => a + (b - a) * k;
const seg = (t, a, b) => clamp((t - a) / (b - a));
const smooth = (k) => k * k * (3 - 2 * k);
const easeOut = (k) => 1 - Math.pow(1 - k, 3);
const easeInOut = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const backOut = (k) => { const s = 1.70158; return 1 + (s + 1) * Math.pow(k - 1, 3) + s * Math.pow(k - 1, 2); };
const spring = (t, a, freq, decay) => (t < a ? 0 : Math.sin((t - a) * freq * Math.PI * 2) * Math.exp(-(t - a) * decay));
const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
const hash = (n) => { const s = Math.sin(n * 91.345 + 47.853) * 24634.6345; return s - Math.floor(s); };
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const col = (hex, k) => new THREE.Color(hex).multiplyScalar(k === undefined ? 1 : k);
const EV = {}; for (const e of F.events) EV[e.station] = e;

// ------------------------------------------------------------------ renderer: linear HDR, graded once at the end
const stage = document.getElementById('stage');
stage.width = RW; stage.height = RH; stage.style.width = RW + 'px'; stage.style.height = RH + 'px';
const renderer = new THREE.WebGLRenderer({ canvas: stage, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(1); renderer.setSize(RW, RH, false);
renderer.toneMapping = THREE.NoToneMapping; renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
const HF = { type: THREE.HalfFloatType, depthBuffer: false };
const rt = new THREE.WebGLRenderTarget(RW, RH, { type: THREE.HalfFloatType, samples: 4 });
const accum = new THREE.WebGLRenderTarget(RW, RH, HF);
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
function quad(mat) { const sc = new THREE.Scene(); const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat); m.frustumCulled = false; sc.add(m); return { mat: mat, draw: (target) => { renderer.setRenderTarget(target); renderer.render(sc, ortho); } }; }
const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

// ------------------------------------------------------------------ set (metres, desk surface at y = 0)
const scene = new THREE.Scene();
scene.background = col(F.lighting === 'night_office' ? 0x04060b : 0x07060a);
const std = (c, r, m) => new THREE.MeshStandardMaterial({ color: c, roughness: r === undefined ? 0.7 : r, metalness: m || 0 });
function put(geo, mat, x, y, z, parent) { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; (parent || scene).add(m); return m; }
/** box with rounded, bevelled edges: sharp CG edges are the fastest tell */
function rbox(w, h, d, r) {
  r = Math.min(r, w / 2 - 1e-4, d / 2 - 1e-4); const b = Math.min(r * 0.6, h / 2 - 1e-4);
  const s = new THREE.Shape(), x = -w / 2 + r, y = -d / 2 + r, W2 = w - 2 * r, D2 = d - 2 * r;
  s.moveTo(x, y - r); s.lineTo(x + W2, y - r); s.quadraticCurveTo(x + W2 + r, y - r, x + W2 + r, y); s.lineTo(x + W2 + r, y + D2);
  s.quadraticCurveTo(x + W2 + r, y + D2 + r, x + W2, y + D2 + r); s.lineTo(x, y + D2 + r); s.quadraticCurveTo(x - r, y + D2 + r, x - r, y + D2);
  s.lineTo(x - r, y); s.quadraticCurveTo(x - r, y - r, x, y - r);
  const g = new THREE.ExtrudeGeometry(s, { depth: Math.max(1e-4, h - 2 * b), bevelEnabled: true, bevelThickness: b, bevelSize: b * 0.9, bevelSegments: 3, curveSegments: 6 });
  g.rotateX(-Math.PI / 2); g.computeBoundingBox(); const bb = g.boundingBox; g.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, -(bb.min.z + bb.max.z) / 2);
  return g;
}
function canvasTex(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return { c: c, g: c.getContext('2d'), t: t }; }
const FONT = '"' + F.font + '", "Segoe UI", Arial, sans-serif';
const ACC = new THREE.Color(F.accent), ACC2 = new THREE.Color(F.accent2);

// room
put(new THREE.PlaneGeometry(9, 5), std(0xb3a28e, 0.95), 0, 1.2, -0.98);
put(new THREE.PlaneGeometry(9, 7), std(0x1c1814, 0.92), 0, -0.76, 0).rotation.x = -Math.PI / 2;
put(rbox(2.0, 0.045, 1.25, 0.02), std(0x5b3b27, 0.58), 0, -0.0225, -0.12);                   // walnut desk
put(rbox(1.25, 0.004, 0.92, 0.03), std(0x1b2025, 0.96), 0.0, 0.002, -0.18);                 // felt mat
// back shelf with books (bokeh detail where the camera looks past the board)
const shelf = new THREE.Group(); shelf.position.set(0.72, 0, -0.86); scene.add(shelf);
put(new THREE.BoxGeometry(0.62, 0.02, 0.2), std(0x3b2a1e, 0.6), 0, 0.42, 0, shelf);
const books = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), std(0xffffff, 0.75), 18); books.castShadow = books.receiveShadow = true; shelf.add(books);
{ const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = V(1, 1, 1), p = V(0, 0, 0), C = [0x6d3b2f, 0x2f4a5c, 0xc9b48a, 0x3f5a3a, 0x8a6d4b, 0x23303f];
  let x = -0.28; for (let i = 0; i < 18; i++) { const w = 0.018 + 0.016 * hash(i), h = 0.16 + 0.09 * hash(i + 40); p.set(x + w / 2, 0.43 + h / 2, 0.01 * hash(i + 7)); q.setFromAxisAngle(V(0, 0, 1), hash(i + 3) > 0.85 ? 0.18 : 0); s.set(w, h, 0.13 + 0.04 * hash(i + 9)); m.compose(p, q, s); books.setMatrixAt(i, m); books.setColorAt(i, new THREE.Color(C[i % C.length])); x += w + 0.003; } }
// plant: a rosette of flattened spheres in a clay pot
const plant = new THREE.Group(); plant.position.set(0.74, 0, -0.5); scene.add(plant);
put(new THREE.CylinderGeometry(0.065, 0.05, 0.1, 32), std(0xa65d38, 0.85), 0, 0.05, 0, plant);
const leafMat = std(0x3f6f33, 0.6), leaves = [];
for (let i = 0; i < 13; i++) { const pv = new THREE.Group(); pv.position.y = 0.095; pv.rotation.y = i * 2.39996; plant.add(pv); const lf = put(new THREE.SphereGeometry(1, 16, 10), leafMat, 0, 0, 0.075, pv); lf.scale.set(0.022, 0.006, 0.08); pv.userData.tilt = 0.45 + 0.4 * hash(i + 21); leaves.push(pv); }
// desk lamp (a practical: you can see the bulb)
function rod(a, b, r, mat, parent) { const d = b.clone().sub(a); const m = put(new THREE.CylinderGeometry(r, r, d.length(), 12), mat, 0, 0, 0, parent); m.position.copy(a).lerp(b, 0.5); m.quaternion.setFromUnitVectors(V(0, 1, 0), d.normalize()); return m; }
const lampMat = std(0x16181c, 0.35, 0.6), lamp = new THREE.Group(); lamp.position.set(-0.78, 0, -0.78); scene.add(lamp);
const ELB = V(0.05, 0.34, 0.02), HEADP = V(0.2, 0.47, 0.14);
put(new THREE.CylinderGeometry(0.07, 0.08, 0.018, 32), lampMat, 0, 0.009, 0, lamp); rod(V(0, 0.018, 0), ELB, 0.008, lampMat, lamp); rod(ELB, HEADP, 0.008, lampMat, lamp);
const lampHead = put(new THREE.ConeGeometry(0.06, 0.1, 32, 1, true), new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.35, metalness: 0.6, side: THREE.DoubleSide }), HEADP.x, HEADP.y, HEADP.z, lamp);
lampHead.rotation.set(0.5, 0, 0.75);
const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffffff }); const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.017, 16, 12), bulbMat); bulb.position.set(0, -0.035, 0); lampHead.add(bulb);

// ------------------------------------------------------------------ stations
const P = { requests: V(-0.3, 0, 0.2), analysis: V(0.03, 0, -0.03), context: V(0.34, 0, -0.2), approval: V(-0.27, 0, -0.32), done: V(0.06, 0, -0.66) };
const graphite = std(0x2a2f36, 0.42, 0.35), softBlack = std(0x15181c, 0.5, 0.2);

// requests: an inbox tray and paper request cards (no names or numbers: the fields are redacted bars)
const tray = new THREE.Group(); tray.position.copy(P.requests); scene.add(tray);
put(rbox(0.25, 0.012, 0.19, 0.012), graphite, 0, 0.006, 0, tray);
put(rbox(0.25, 0.05, 0.012, 0.005), graphite, 0, 0.025, -0.089, tray); put(rbox(0.25, 0.03, 0.012, 0.005), graphite, 0, 0.015, 0.089, tray);
put(rbox(0.012, 0.04, 0.19, 0.005), graphite, -0.119, 0.02, 0, tray); put(rbox(0.012, 0.04, 0.19, 0.005), graphite, 0.119, 0.02, 0, tray);
const inboxLbl = canvasTex(256, 64); const inboxScr = new THREE.Mesh(new THREE.PlaneGeometry(0.11, 0.0275), new THREE.MeshBasicMaterial({ map: inboxLbl.t }));
inboxScr.position.set(0, 0.016, 0.0956); tray.add(inboxScr);
const CARD_COUNT = 7, CARD_T0 = 0.05, CARD_STEP = 0.2;
const deco = canvasTex(256, 168);
{ const g = deco.g; g.fillStyle = '#d9d3c7'; g.fillRect(0, 0, 256, 168); g.fillStyle = '#d9d2c4'; for (let i = 0; i < 5; i++) g.fillRect(22, 46 + i * 22, 140 + 60 * hash(i), 9); g.fillStyle = F.accent2; g.fillRect(0, 0, 256, 20); deco.t.needsUpdate = true; }
const paper = std(0xcfc9bd, 0.9);
const decoTop = new THREE.MeshStandardMaterial({ map: deco.t, roughness: 0.85 });
const cardGeo = new THREE.BoxGeometry(0.15, 0.0022, 0.1);
const cards = [];
for (let k = 0; k < CARD_COUNT - 1; k++) { const m = new THREE.Mesh(cardGeo, [paper, paper, decoTop, paper, paper, paper]); m.castShadow = m.receiveShadow = true; scene.add(m); cards.push(m); }
const heroTex = canvasTex(512, 340);
const heroTop = new THREE.MeshStandardMaterial({ map: heroTex.t, roughness: 0.8, emissive: new THREE.Color(1, 1, 1), emissiveMap: heroTex.t, emissiveIntensity: 0.0 });
const hero = new THREE.Mesh(cardGeo, [paper, paper, heroTop, paper, paper, paper]); hero.castShadow = hero.receiveShadow = true; scene.add(hero);

// analysis: an AI core (faceted glass with glowing edges) on a dock, two orbit rings and a scan fan
const dock = new THREE.Group(); dock.position.copy(P.analysis); scene.add(dock);
put(rbox(0.16, 0.022, 0.16, 0.05), softBlack, 0, 0.011, 0, dock);
const ringMat = new THREE.MeshBasicMaterial({ color: ACC.clone() });
const dockRing = new THREE.Mesh(new THREE.TorusGeometry(0.058, 0.0025, 10, 96), ringMat); dockRing.rotation.x = -Math.PI / 2; dockRing.position.y = 0.0235; dock.add(dockRing);
const core = new THREE.Group(); dock.add(core);
const coreGeo = new THREE.IcosahedronGeometry(0.042, 1);
const coreMat = new THREE.MeshPhysicalMaterial({ color: 0x0c1418, roughness: 0.12, metalness: 0.25, clearcoat: 1, clearcoatRoughness: 0.08, emissive: ACC.clone(), emissiveIntensity: 0.05, flatShading: true });
const coreMesh = new THREE.Mesh(coreGeo, coreMat); coreMesh.castShadow = true; core.add(coreMesh);
const edgeMat = new THREE.LineBasicMaterial({ color: ACC.clone() }); core.add(new THREE.LineSegments(new THREE.EdgesGeometry(coreGeo), edgeMat));
const orbitA = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.0016, 8, 120), new THREE.MeshBasicMaterial({ color: ACC.clone() })); core.add(orbitA);
const orbitB = new THREE.Mesh(new THREE.TorusGeometry(0.078, 0.0012, 8, 120), new THREE.MeshBasicMaterial({ color: ACC2.clone() })); core.add(orbitB);
const fanMat = new THREE.MeshBasicMaterial({ color: ACC.clone(), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
const fan = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.12, 48, 1, true), fanMat); scene.add(fan);
const coreLight = new THREE.PointLight(ACC.clone(), 0, 0.9, 2); scene.add(coreLight);

// context: three business-context tiles
const tiles = [], tileTex = [];
for (let i = 0; i < 3; i++) {
  const tx = canvasTex(256, 340); tileTex.push(tx);
  const g = new THREE.Group(); const a = (i - 1) * 0.3; g.position.set(P.context.x + (i - 1) * 0.088, 0, P.context.z - 0.03 * Math.abs(i - 1)); g.rotation.y = -a; scene.add(g);
  put(rbox(0.075, 0.012, 0.1, 0.006), softBlack, 0, 0.05, 0, g).rotation.x = Math.PI / 2;
  const face = new THREE.Mesh(new THREE.PlaneGeometry(0.066, 0.088), new THREE.MeshBasicMaterial({ map: tx.t })); face.position.set(0, 0.05, 0.0062); g.add(face);
  put(new THREE.BoxGeometry(0.03, 0.004, 0.02), softBlack, 0, 0.002, 0, g);
  tiles.push(g);
}
const linkMat = new THREE.MeshBasicMaterial({ color: ACC.clone(), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
const links = [0, 1, 2].map(() => { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.0012, 0.0012, 1, 6), linkMat.clone()); scene.add(m); return m; });

// approval: a slanted console with a review screen and one big button a person presses
const consoleG = new THREE.Group(); consoleG.position.copy(P.approval); consoleG.rotation.y = 0.35; scene.add(consoleG);
put(rbox(0.17, 0.03, 0.13, 0.015), graphite, 0, 0.015, 0, consoleG);
const slab = put(rbox(0.16, 0.012, 0.1, 0.01), softBlack, 0, 0.045, -0.005, consoleG); slab.rotation.x = 0.42;
const apTex = canvasTex(400, 160); const apScr = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.048), new THREE.MeshBasicMaterial({ map: apTex.t }));
apScr.position.set(0, 0.0072, -0.018); apScr.rotation.x = -Math.PI / 2; slab.add(apScr);
const btnMat = new THREE.MeshStandardMaterial({ color: ACC2.clone(), roughness: 0.3, emissive: ACC2.clone(), emissiveIntensity: 0.4 });
const btnBase = put(new THREE.CylinderGeometry(0.03, 0.032, 0.006, 40), softBlack, 0, 0.007, 0.03, slab);
const btn = put(new THREE.CylinderGeometry(0.024, 0.025, 0.012, 40), btnMat, 0, 0.014, 0.03, slab);

// done board: a monitor that checks off each step as it happens and ends on the call to action
const board = new THREE.Group(); board.position.copy(P.done); scene.add(board);
put(rbox(0.12, 0.012, 0.09, 0.02), graphite, 0, 0.006, 0, board); rod(V(0, 0.01, 0), V(0, 0.12, -0.01), 0.008, graphite, board);
put(rbox(0.46, 0.022, 0.3, 0.012), softBlack, 0, 0.27, -0.012, board).rotation.x = Math.PI / 2;
const bdTex = canvasTex(1024, 640); const bdScr = new THREE.Mesh(new THREE.PlaneGeometry(0.43, 0.27), new THREE.MeshBasicMaterial({ map: bdTex.t })); bdScr.position.set(0, 0.27, 0.0002); board.add(bdScr);


// a glowing route in the mat joining the stations, lit as the request travels it
const route = new THREE.CatmullRomCurve3([V(-0.3, 0.004, 0.2), V(-0.12, 0.004, 0.12), V(0.03, 0.004, -0.03), V(0.22, 0.004, -0.06), V(0.34, 0.004, -0.2), V(0.05, 0.004, -0.3), V(-0.27, 0.004, -0.32), V(-0.12, 0.004, -0.5), V(0.06, 0.004, -0.6)]);
const routeMat = new THREE.MeshBasicMaterial({ color: ACC.clone().multiplyScalar(0.08) });
put(new THREE.TubeGeometry(route, 240, 0.0018, 6, false), routeMat, 0, 0, 0).castShadow = false;
const PULSES = 40; const pulses = new THREE.InstancedMesh(new THREE.SphereGeometry(0.0034, 10, 8), new THREE.MeshBasicMaterial({ color: ACC.clone().multiplyScalar(2.2) }), PULSES); scene.add(pulses);
const ROUTE_AT = { requests: 0, analysis: 0.22, context: 0.47, approval: 0.73, done: 1 };

// dust in the light: drifting points (round sprite, additive), a pure function of t
const DUST = 320, dustPos = new Float32Array(DUST * 3), dustGeo = new THREE.BufferGeometry(); dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
const dot = canvasTex(64, 64); { const g = dot.g, gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.4, 'rgba(255,255,255,0.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64); dot.t.needsUpdate = true; }
const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({ map: dot.t, color: col(F.lighting === 'night_office' ? 0x9fbfff : 0xffd7a8, 1.5), size: 0.0042, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false }));
scene.add(dust);

// ------------------------------------------------------------------ lights (one motivated key, sky fill, practicals)
const LP = {
  golden_hour: { key: 0xffb36e, keyI: 5.2, keyPos: V(-2.7, 2.1, 1.0), soft: 0.2, sky: 0x9cb6ff, skyI: 0.5, amb: 0.1, blinds: true, lamp: 0, lampOn: 4.5 },
  night_office: { key: 0x8db2ff, keyI: 1.5, keyPos: V(-2.7, 2.4, 0.6), soft: 0.25, sky: 0x3d5a99, skyI: 0.22, amb: 0.06, blinds: true, lamp: 6.5, lampOn: 6.5 },
  studio_soft: { key: 0xfff0de, keyI: 3.4, keyPos: V(1.7, 2.1, 1.9), soft: 0.95, sky: 0xdde6ff, skyI: 0.75, amb: 0.16, blinds: false, lamp: 0, lampOn: 0 },
}[F.lighting];
const KEY_AT = V(0.05, 0.1, -0.35);
const key = new THREE.DirectionalLight(LP.key, LP.keyI); key.target.position.copy(KEY_AT); scene.add(key, key.target);
key.castShadow = true; key.shadow.mapSize.set(2048, 2048); Object.assign(key.shadow.camera, { left: -1.3, right: 1.3, top: 1.3, bottom: -1.3, near: 0.5, far: 8 }); key.shadow.bias = -0.0004; key.shadow.normalBias = 0.01;
const sky = new THREE.DirectionalLight(LP.sky, LP.skyI); sky.target.position.set(0, 0.1, -0.2); scene.add(sky, sky.target);
sky.castShadow = true; sky.shadow.mapSize.set(1024, 1024); Object.assign(sky.shadow.camera, { left: -1.3, right: 1.3, top: 1.3, bottom: -1.3, near: 0.5, far: 9 }); sky.shadow.bias = -0.0006;
const lampLight = new THREE.SpotLight(0xffb36b, 0, 2.6, 0.8, 0.55, 2); scene.add(lampLight, lampLight.target); lampLight.castShadow = true; lampLight.shadow.mapSize.set(1024, 1024); lampLight.shadow.bias = -0.0005;
scene.add(new THREE.AmbientLight(0x2c2e3a, LP.amb));
// blinds: slats between the key and the room, out of frame, painting stripes across wall and desk
const blinds = new THREE.Group(); blinds.position.copy(KEY_AT).lerp(LP.keyPos, 0.55); blinds.lookAt(KEY_AT); blinds.visible = LP.blinds; scene.add(blinds);
for (let i = 0; i < 18; i++) { const s = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.05, 0.01), std(0xffffff)); s.position.y = (i - 8.5) * 0.105; s.castShadow = true; blinds.add(s); }

// ------------------------------------------------------------------ story state at time t
const stationK = (s, t) => (EV[s] ? seg(t, EV[s].at, EV[s].at + EV[s].dur) : 0);
const after = (s, t, d) => (EV[s] ? t >= EV[s].at + (d || 0) : false);
const cardRest = (k) => V(P.requests.x + 0.006 * (hash(k) - 0.5), 0.014 + 0.0026 * k, P.requests.z + 0.008 * (hash(k + 5) - 0.5));
const HOVER = {
  analysis: V(P.analysis.x + 0.115, 0.075, P.analysis.z + 0.06),
  context: V(P.context.x - 0.02, 0.07, P.context.z + 0.1),
  approval: V(P.approval.x + 0.07, 0.075, P.approval.z + 0.11),
  done: V(P.done.x, 0.27, P.done.z + 0.03),
};
function bezierJump(a, b, k, lift) { const m = a.clone().lerp(b, 0.5); m.y = Math.max(a.y, b.y) + lift; const u = 1 - k; return V(u * u * a.x + 2 * u * k * m.x + k * k * b.x, u * u * a.y + 2 * u * k * m.y + k * k * b.y, u * u * a.z + 2 * u * k * m.z + k * k * b.z); }
/** where the hero request is, and how it is turned, at time t */
function heroPose(t) {
  const k6 = CARD_COUNT - 1, landAt = CARD_T0 + CARD_STEP * k6;
  const rest = cardRest(k6);
  let pos, rx = 0, ry = 0, sc = 1;
  if (t < landAt + 0.3) { const d = cardDrop(t, k6); pos = d.p; rx = d.rx; ry = d.ry; }
  else pos = rest.clone();
  const legs = [['requests', 'analysis', rest], ['analysis', 'context'], ['context', 'approval'], ['approval', 'done']];
  for (const L of legs) {
    const to = L[1]; if (!EV[to]) continue;
    const from = L[2] || HOVER[L[0]];
    const k = easeInOut(seg(t, EV[to].at - 0.1, EV[to].at + 0.55));
    if (k > 0) { pos = bezierJump(from, HOVER[to], k, to === 'done' ? 0.08 : 0.05); rx = lerp(rx, to === 'done' ? 1.4 : 0.95, Math.min(1, k * 1.4)); ry = lerp(ry, to === 'approval' ? 0.35 : to === 'context' ? -0.25 : -0.35, k); }
  }
  // hover bob while at a station
  if (after('analysis', t, 0.55)) pos.y += 0.004 * Math.sin(t * 2.1);
  if (EV.done) sc = 1 - easeInOut(seg(t, EV.done.at + 0.35, EV.done.at + 0.8));
  return { pos: pos, rx: rx, ry: ry, sc: sc };
}
function cardDrop(t, k) {
  const a = CARD_T0 + CARD_STEP * k, rest = cardRest(k);
  const f = seg(t, a - 0.32, a);                                     // falling for 0.32 s, lands at a
  const p = rest.clone(); p.y += 0.34 * (1 - f * f) * (t < a ? 1 : 0);
  p.x += (1 - f) * 0.05 * (hash(k + 11) - 0.5); p.z += (1 - f) * 0.06 * (hash(k + 13) - 0.3);
  const settle = 0.06 * spring(t, a, 5, 9);
  return { p: p, rx: (1 - f) * 0.5 * (hash(k + 2) - 0.5) + settle, ry: (1 - f) * 0.9 * (hash(k + 4) - 0.5) + 0.12 * (hash(k + 8) - 0.5), vis: t >= a - 0.32 };
}
const progressAlongRoute = (t) => {
  let p = 0; for (const s of ['analysis', 'context', 'approval', 'done']) if (EV[s]) p = Math.max(p, lerp(p, ROUTE_AT[s], easeInOut(seg(t, EV[s].at - 0.1, EV[s].at + 0.55))));
  return p;
};
const warmth = (t) => (F.lighting === 'golden_hour' ? lerp(0.78, 1, smooth(seg(t, EV.analysis.at, EV.analysis.at + 1.6))) : 1);

function pose(t) {
  for (let k = 0; k < CARD_COUNT - 1; k++) { const d = cardDrop(t, k); cards[k].visible = d.vis; cards[k].position.copy(d.p); cards[k].rotation.set(d.rx, d.ry, 0); }
  const hp = heroPose(t); hero.visible = t >= CARD_T0 + CARD_STEP * (CARD_COUNT - 1) - 0.32 && hp.sc > 0.01; hero.position.copy(hp.pos); hero.rotation.set(hp.rx, hp.ry, 0, 'YXZ'); hero.scale.setScalar(Math.max(0.001, hp.sc));
  heroTop.emissiveIntensity = 0;
  // core: asleep, pops awake with a squash, hovers, rings orbit
  const a = EV.analysis.at, wake = seg(t, a, a + 0.38), on = smooth(seg(t, a, a + 0.5));
  const pop = backOut(wake), sq = 0.12 * spring(t, a + 0.38, 4, 7);
  core.position.y = lerp(0.05, 0.135, pop) + 0.006 * Math.sin(t * 1.7) * on;
  core.scale.set(lerp(0.62, 1, pop) * (1 + sq * 0.5), lerp(0.62, 1, pop) * (1 - sq), lerp(0.62, 1, pop) * (1 + sq * 0.5));
  coreMesh.rotation.set(t * 0.35, t * 0.5, 0);
  orbitA.rotation.set(1.2 + 0.25 * Math.sin(t * 0.7), t * 1.1, 0); orbitB.rotation.set(0.4, -t * 0.8, 0.9 + 0.2 * Math.cos(t * 0.6));
  orbitA.visible = orbitB.visible = on > 0.02; orbitA.scale.setScalar(lerp(0.4, 1, on)); orbitB.scale.setScalar(lerp(0.3, 1, on));
  coreMat.emissiveIntensity = 0.05 + 0.5 * on; edgeMat.color.copy(ACC).multiplyScalar(0.25 + 2.4 * on);
  ringMat.color.copy(ACC).multiplyScalar(0.15 + 1.6 * on);
  coreLight.position.set(P.analysis.x, 0.14, P.analysis.z + 0.02); coreLight.intensity = 0.45 * on;
  // scan fan from the core down onto the card while it is read
  const scan = seg(t, a + 0.35, a + 1.7), scanVis = scan > 0 && scan < 1 ? Math.sin(Math.PI * scan) : 0;
  fanMat.opacity = 0.22 * scanVis; fan.visible = scanVis > 0.01;
  { const top = V(P.analysis.x, 0.12, P.analysis.z), tgt = hp.pos.clone(); tgt.x += 0.05 * Math.sin(scan * Math.PI * 2.0); const d = tgt.clone().sub(top), L = d.length();
    fan.position.copy(top).lerp(tgt, 0.5); fan.scale.set(1.1, L / 0.12, 0.4); fan.quaternion.setFromUnitVectors(V(0, -1, 0), d.normalize()); }
  // context tiles light one by one, light lines reach from the card
  for (let i = 0; i < 3; i++) {
    const at = EV.context.at + 0.55 + i * 0.25, k = seg(t, at - 0.12, at + 0.1), out = seg(t, EV.approval.at, EV.approval.at + 0.4);
    tiles[i].position.y = 0.006 * backOut(seg(t, at - 0.05, at + 0.25)) * (1 - out);
    const L = links[i], from = hp.pos, to = V(tiles[i].position.x, 0.05, tiles[i].position.z), d = to.clone().sub(from);
    L.visible = k > 0 && out < 1; L.material.opacity = 0.85 * k * (1 - out); L.position.copy(from).lerp(to, 0.5); L.scale.set(1, d.length(), 1); L.quaternion.setFromUnitVectors(V(0, 1, 0), d.normalize());
  }
  // approval: the press, with anticipation and a damped spring back
  const pr = EV.approval.at + 0.7;
  btn.position.y = 0.014 - 0.007 * Math.exp(-Math.pow((t - pr) / 0.06, 2)) - 0.0012 * spring(t, pr + 0.05, 6, 8);
  btnMat.emissive.copy(t >= pr ? new THREE.Color(0x35d07f) : ACC2); btnMat.color.copy(btnMat.emissive); btnMat.emissiveIntensity = t >= pr ? 1.4 : 0.4 + 0.25 * Math.sin(t * 4);
  // route and pulses
  const rp = progressAlongRoute(t), m = new THREE.Matrix4(), q = new THREE.Vector3();
  routeMat.color.copy(ACC).multiplyScalar(0.06 + 0.5 * smooth(seg(t, EV.analysis.at, EV.analysis.at + 0.6)));
  for (let i = 0; i < PULSES; i++) { const u = ((i / PULSES + t * 0.06) % 1); const vis = u <= rp + 1e-4 && t > EV.analysis.at; route.getPointAt(u, q); m.makeScale(vis ? 1 : 0.0001, vis ? 1 : 0.0001, vis ? 1 : 0.0001); m.setPosition(q.x, 0.0055, q.z); pulses.setMatrixAt(i, m); }
  pulses.instanceMatrix.needsUpdate = true;
  // lamp: flicker then on (golden hour switches it on as the work starts; night has it on)
  const lo = F.lighting === 'golden_hour' ? (t < a + 0.2 ? 0 : t < a + 0.3 ? (Math.floor(t * 60) % 2) * 0.6 : t < a + 0.36 ? 0.2 : smooth(seg(t, a + 0.36, a + 0.5))) : 1;
  const lampI = F.lighting === 'golden_hour' ? LP.lampOn * lo : LP.lamp;
  lampLight.intensity = lampI; bulbMat.color.setScalar(0.12 + (lampI > 0 ? 5 * lampI / Math.max(1, LP.lampOn || 1) : 0));
  for (let i = 0; i < leaves.length; i++) leaves[i].rotation.x = -leaves[i].userData.tilt - 0.035 * Math.sin(t * 1.05 + i * 1.7);
  for (let i = 0; i < DUST; i++) {
    const ph = hash(i) * 6.283, s = 0.15 + 0.2 * hash(i + 99), dir = hash(i + 5) < 0.34 ? -1 : 1;
    dustPos[i * 3] = -0.8 + 1.6 * hash(i + 1) + 0.03 * Math.sin(t * s + ph);
    dustPos[i * 3 + 1] = 0.04 + 0.85 * hash(i + 2) + ((dir * t * 0.026 * (0.5 + hash(i + 3))) % 0.35);
    dustPos[i * 3 + 2] = -0.85 + 1.25 * hash(i + 4) + 0.03 * Math.cos(t * s * 0.8 + ph);
  }
  dustGeo.attributes.position.needsUpdate = true;
  const w = warmth(t); key.intensity = LP.keyI * w; key.color.setHex(LP.key).lerp(new THREE.Color(0x9fb4d8), (1 - w) * 0.8);
}

// ------------------------------------------------------------------ the textures drawn from t (screens, cards, labels)
function rr(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
function check(g, x, y, s, c) { g.strokeStyle = c; g.lineWidth = s * 0.22; g.lineCap = 'round'; g.lineJoin = 'round'; g.beginPath(); g.moveTo(x - s * 0.45, y); g.lineTo(x - s * 0.1, y + s * 0.35); g.lineTo(x + s * 0.5, y - s * 0.4); g.stroke(); }
function fitText(g, text, maxW, size, weight) { let s = size; do { g.font = weight + ' ' + s + 'px ' + FONT; if (g.measureText(text).width <= maxW) break; s -= 2; } while (s > 10); return s; }
function drawTextures(t) {
  // inbox counter: the number of cards that have actually landed (literal, not a claim)
  { const g = inboxLbl.g, n = Math.max(0, Math.min(CARD_COUNT, Math.floor((t - CARD_T0) / CARD_STEP + 1 + 1e-6))) - (after('analysis', t, 0.3) ? 1 : 0);
    g.fillStyle = '#07090c'; g.fillRect(0, 0, 256, 64); g.font = '700 30px ' + FONT; g.fillStyle = F.accent2; g.textBaseline = 'middle'; g.fillText('INBOX', 16, 33); g.textAlign = 'right'; g.fillText(String(Math.max(0, n)), 240, 33); g.textAlign = 'left'; inboxLbl.t.needsUpdate = true; }
  // hero request card: fields highlight as they are read, a context check, the approval stamp
  { const g = heroTex.g, W = 512, H = 340; g.fillStyle = '#dcd6ca'; g.fillRect(0, 0, W, H); g.fillStyle = F.accent; g.fillRect(0, 0, W, 46);
    g.font = '800 26px ' + FONT; g.fillStyle = '#0b0f14'; g.textBaseline = 'middle'; g.fillText('REQUEST', 22, 24);
    const names = ['From', 'Topic', 'Priority'];
    for (let i = 0; i < 3; i++) {
      const y = 92 + i * 62, read = seg(t, EV.analysis.at + 0.9 + i * 0.22, EV.analysis.at + 1.05 + i * 0.22);
      if (read > 0) { g.fillStyle = 'rgba(' + Math.round(ACC.r * 255) + ',' + Math.round(ACC.g * 255) + ',' + Math.round(ACC.b * 255) + ',' + (0.28 * read).toFixed(3) + ')'; rr(g, 14, y - 24, W - 28, 48, 10); g.fill(); }
      g.font = '700 24px ' + FONT; g.fillStyle = '#4a4f57'; g.fillText(names[i], 30, y);
      g.fillStyle = '#c9c2b4'; rr(g, 150, y - 9, 170 + 120 * hash(i + 31), 18, 9); g.fill();
      const ok = seg(t, EV.context.at + 0.55 + i * 0.25, EV.context.at + 0.7 + i * 0.25);
      if (ok > 0) { g.globalAlpha = ok; check(g, W - 50, y, 30, '#15a05a'); g.globalAlpha = 1; }
    }
    const st = seg(t, EV.approval.at + 0.7, EV.approval.at + 0.85);
    if (st > 0) { g.save(); g.translate(W - 150, H - 52); g.rotate(-0.12); g.globalAlpha = st; g.scale(1.4 - 0.4 * st, 1.4 - 0.4 * st); g.strokeStyle = '#15a05a'; g.lineWidth = 5; rr(g, -110, -26, 220, 52, 10); g.stroke(); g.font = '900 30px ' + FONT; g.fillStyle = '#15a05a'; g.textAlign = 'center'; g.fillText('APPROVED', 0, 2); g.restore(); g.textAlign = 'left'; }
    heroTex.t.needsUpdate = true; }
  // context tiles
  for (let i = 0; i < 3; i++) {
    const g = tileTex[i].g, k = seg(t, EV.context.at + 0.55 + i * 0.25, EV.context.at + 0.7 + i * 0.25);
    g.fillStyle = '#0d1116'; g.fillRect(0, 0, 256, 340); g.strokeStyle = k > 0 ? F.accent : '#2a313a'; g.lineWidth = 8; rr(g, 8, 8, 240, 324, 22); g.stroke();
    g.fillStyle = '#e8edf2'; const s = fitText(g, F.contextLabels[i], 210, 34, '800'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(F.contextLabels[i], 128, 70);
    g.fillStyle = '#2a313a'; for (let j = 0; j < 4; j++) { rr(g, 40, 120 + j * 34, 176 - 40 * hash(i * 7 + j), 14, 7); g.fill(); }
    if (k > 0) { g.globalAlpha = k; g.fillStyle = F.accent; g.beginPath(); g.arc(128, 286, 30, 0, Math.PI * 2); g.fill(); check(g, 128, 288, 34, '#0b0f14'); g.globalAlpha = 1; }
    g.textAlign = 'left'; tileTex[i].t.needsUpdate = true;
  }
  // approval screen
  { const g = apTex.g, done = t >= EV.approval.at + 0.7; g.fillStyle = done ? '#0d2a1a' : '#0d1116'; g.fillRect(0, 0, 400, 160); g.textBaseline = 'middle'; g.textAlign = 'center';
    g.font = '800 40px ' + FONT; g.fillStyle = done ? '#45e08f' : F.accent2; g.fillText(done ? 'APPROVED' : 'REVIEW', 200, 58);
    g.font = '600 24px ' + FONT; g.fillStyle = '#c9d3dc'; fitText(g, done ? F.approverLabel : 'Waiting for a person', 360, 24, '600'); g.fillText(done ? F.approverLabel : 'Waiting for a person', 200, 112); g.textAlign = 'left'; apTex.t.needsUpdate = true; }
  // done board: each step checks off when it happens; ends on the call to action written in the scene
  { const g = bdTex.g, W = 1024, H = 640; g.fillStyle = '#080b10'; g.fillRect(0, 0, W, H);
    g.fillStyle = F.accent; g.beginPath(); g.arc(48, 56, 12, 0, Math.PI * 2); g.fill(); g.font = '800 44px ' + FONT; g.fillStyle = '#e8edf2'; g.textBaseline = 'middle'; g.fillText('WORKFLOW', 76, 56);
    const rows = [['Request received', 'requests', 0.3], ['Read by the AI', 'analysis', 1.6], ['Checked against context', 'context', 1.3], [F.approverLabel, 'approval', 0.8], ['Completed', 'done', 0.55]];
    const doneK = EV.done ? seg(t, EV.done.at + 0.55, EV.done.at + 0.9) : 0;
    const compact = doneK > 0 ? 1 - 0.55 * smooth(doneK) : 1;
    for (let i = 0; i < rows.length; i++) {
      const y = 138 + i * 82 * compact, ok = after(rows[i][1], t, rows[i][2]), kk = EV[rows[i][1]] ? seg(t, EV[rows[i][1]].at + rows[i][2], EV[rows[i][1]].at + rows[i][2] + 0.18) : 0;
      g.globalAlpha = compact; g.fillStyle = ok ? 'rgba(53,208,127,0.10)' : 'rgba(255,255,255,0.03)'; rr(g, 36, y - 34, W - 72, 68, 14); g.fill();
      g.font = '700 40px ' + FONT; g.fillStyle = ok ? '#e8edf2' : '#5b6672'; g.fillText(rows[i][0], 80, y);
      if (ok) { g.globalAlpha = compact * kk; check(g, W - 92, y, 40, '#35d07f'); }
      g.globalAlpha = 1;
    }
    if (doneK > 0) { g.globalAlpha = smooth(doneK); g.textAlign = 'center'; g.fillStyle = F.accent; const s = fitText(g, F.cta, W - 100, 84, '900'); g.fillText(F.cta, W / 2, H - 120);
      const typed = Math.floor(seg(t, EV.done.at + 0.9, EV.done.at + 0.9 + F.cta.length / 18) * F.cta.length + 1e-6);
      g.globalAlpha = 1; g.fillStyle = '#080b10'; const full = g.measureText(F.cta).width, shown = g.measureText(F.cta.slice(0, typed)).width;
      g.fillRect(W / 2 - full / 2 + shown, H - 120 - s * 0.7, full - shown + 4, s * 1.4);
      if (typed < F.cta.length && Math.floor(t * 3) % 2 === 0) { g.fillStyle = F.accent; g.fillRect(W / 2 - full / 2 + shown + 2, H - 120 - s * 0.45, s * 0.5, s * 0.9); }
      g.textAlign = 'left'; }
    bdTex.t.needsUpdate = true; }
}

// ------------------------------------------------------------------ camera: one lens, one eased curve per shot
const LONG = Math.max(F.W, F.H), SHORT = Math.min(F.W, F.H);
const fovShort = 2 * Math.atan(12 / F.lensMm);
const vfov = F.H >= F.W ? 2 * Math.atan(Math.tan(fovShort / 2) * F.H / F.W) : fovShort;
const camera = new THREE.PerspectiveCamera(vfov * 180 / Math.PI, F.W / F.H, 0.01, 30);
const ANCHOR = { overview: V(-0.02, 0.04, -0.2), requests: V(-0.3, 0.035, 0.18), analysis: V(0.03, 0.1, -0.0), context: V(0.31, 0.065, -0.14), approval: V(-0.23, 0.07, -0.25), done: V(0.06, 0.25, -0.62) };
const YAW = { overview: 0.0, requests: 0.32, analysis: 0.0, context: -0.42, approval: 0.38, done: 0.05 };
const DIST = { overview: 2.3, requests: 0.95, analysis: 0.9, context: 0.95, approval: 0.95, done: 1.55 };
const MOVES = {
  push_in: [[0.14, 0.3, 0.78], [0.11, 0.25, 0.62], [0.06, 0.17, 0.46], [0.04, 0.14, 0.38]],
  crane_up: [[0.07, 0.05, 0.56], [0.07, 0.1, 0.53], [0.03, 0.32, 0.46], [0.0, 0.47, 0.38]],
  dolly: [[-0.36, 0.17, 0.54], [-0.12, 0.18, 0.51], [0.12, 0.16, 0.49], [0.3, 0.15, 0.47]],
  top_down: [[0.0, 0.92, 0.34], [0.0, 0.86, 0.29], [0.02, 0.69, 0.22], [0.02, 0.61, 0.2]],
  hero_low: [[0.22, 0.035, 0.64], [0.18, 0.04, 0.53], [0.1, 0.05, 0.41], [0.07, 0.055, 0.34]],
};
const eye = V(0, 0, 0), look = V(0, 0, 0), right = V(0, 0, 0), up = V(0, 0, 0), tmp = V(0, 0, 0);
const shotAt = (t) => { let s = F.shots[0]; for (const x of F.shots) if (t >= x.start) s = x; return s; };
function rigPoint(sh, o, out) {
  const yaw = YAW[sh.subject], d = DIST[sh.subject] * F.lensMm / 35, T = ANCHOR[sh.subject];
  const rx = Math.cos(yaw), rz = -Math.sin(yaw), bx = Math.sin(yaw), bz = Math.cos(yaw);
  return out.set(T.x + (o[0] * rx + o[2] * bx) * d, T.y + o[1] * d, T.z + (o[0] * rz + o[2] * bz) * d);
}
function shoot(t, k, n) {
  const sh = shotAt(t), raw = seg(t, sh.start, sh.end), p = lerp(raw, easeInOut(raw), 0.65);   // keep some speed at the cut: cut on motion
  const T = ANCHOR[sh.subject];
  if (sh.camera === 'orbit') {
    const yaw = YAW[sh.subject] + lerp(-0.6, 0.5, p), d = DIST[sh.subject] * F.lensMm / 35 * 0.56;
    eye.set(T.x + Math.sin(yaw) * d, T.y + 0.2 * DIST[sh.subject] * F.lensMm / 35, T.z + Math.cos(yaw) * d);
  } else {
    const c = MOVES[sh.camera], u = 1 - p, a = rigPoint(sh, c[0], V(0, 0, 0)), b = rigPoint(sh, c[1], V(0, 0, 0)), cc = rigPoint(sh, c[2], V(0, 0, 0)), dd = rigPoint(sh, c[3], V(0, 0, 0));
    eye.set(0, 0, 0).addScaledVector(a, u * u * u).addScaledVector(b, 3 * u * u * p).addScaledVector(cc, 3 * u * p * p).addScaledVector(dd, p * p * p);
  }
  look.copy(T); look.y += 0.012 * (1 - p);
  camera.position.copy(eye); camera.up.set(0, 1, 0); camera.lookAt(look); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
  if (n === 1) return;
  // thin lens: the eye moves on a small disc and the frustum is sheared so the focus plane stays put -> depth of field
  const Fd = eye.distanceTo(look), lens = F.dofAperture * (sh.subject === 'overview' ? 0.55 : 1);
  const r = Math.sqrt(halton(k + 1, 2)) * lens, th = halton(k + 1, 3) * Math.PI * 2, lx = Math.cos(th) * r, ly = Math.sin(th) * r;
  right.setFromMatrixColumn(camera.matrixWorld, 0); up.setFromMatrixColumn(camera.matrixWorld, 1);
  camera.position.addScaledVector(right, lx).addScaledVector(up, ly); camera.updateMatrixWorld();
  const e = camera.projectionMatrix.elements, jx = halton(k + 1, 5) - 0.5, jy = halton(k + 1, 7) - 0.5;   // sub-pixel jitter -> anti-aliasing
  e[8] += -e[0] * lx / Fd + 2 * jx / RW; e[9] += -e[5] * ly / Fd + 2 * jy / RH;
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}
function lights(k, n) {
  const s = n > 1 ? LP.soft : 0;                       // an area-sized key -> soft shadow edges
  key.position.set(LP.keyPos.x + (halton(k + 1, 11) - 0.5) * s, LP.keyPos.y + (halton(k + 1, 13) - 0.5) * s, LP.keyPos.z + (halton(k + 1, 17) - 0.5) * s);
  const h1 = n > 1 ? halton(k + 1, 19) : 0.5, h2 = n > 1 ? halton(k + 1, 23) : 0.3, ph = h2 * Math.PI * 2, c = Math.sqrt(h1), r = Math.sqrt(1 - h1);
  sky.position.set(Math.cos(ph) * r * 4, c * 4 + 0.3, Math.sin(ph) * r * 4 + 1.0);   // cosine-weighted sky -> soft contact shadows
  bulb.getWorldPosition(lampLight.position); const j = n > 1 ? 0.025 : 0;
  lampLight.position.x += (halton(k + 1, 29) - 0.5) * j; lampLight.position.z += (halton(k + 1, 31) - 0.5) * j; lampLight.target.position.set(-0.35, 0, -0.3);
}

// ------------------------------------------------------------------ overlay: headline per shot, word-by-word captions
const ov = canvasTex(RW, RH); ov.t.colorSpace = THREE.NoColorSpace;
function chunks(words) {
  const out = []; let cur = [];
  for (const w of words) { if (cur.length && (w.s !== cur[0].s || cur.length >= 4 || cur.map((x) => x.w).join(' ').length + w.w.length > 24)) { out.push(cur); cur = []; } cur.push(w); if (/[.!?,;:]$/.test(w.w) && cur.length >= 2) { out.push(cur); cur = []; } }
  if (cur.length) out.push(cur); return out;
}
const CHUNKS = chunks(F.words);
function wrap(g, text, maxW) { const ws = text.split(' '), lines = []; let cur = ''; for (const w of ws) { const n = cur ? cur + ' ' + w : w; if (g.measureText(n).width > maxW && cur) { lines.push(cur); cur = w; } else cur = n; } if (cur) lines.push(cur); return lines.slice(0, 3); }
function drawOverlay(t) {
  const g = ov.g; g.clearRect(0, 0, RW, RH); g.textBaseline = 'middle'; g.textAlign = 'center';
  const sh = shotAt(t);
  if (sh.onScreen) {
    const k = seg(t, sh.start + 0.08, sh.start + 0.45), o = 1 - seg(t, sh.end - 0.22, sh.end), a = easeOut(k) * o;
    if (a > 0) {
      const size = Math.round(66 * U); g.font = '900 ' + size + 'px ' + FONT; const lines = wrap(g, sh.onScreen, RW * 0.84);
      const y0 = RH * (F.H >= F.W ? 0.15 : 0.12) + (1 - easeOut(k)) * 22 * U;
      g.globalAlpha = a; g.fillStyle = F.accent; rr(g, RW / 2 - 34 * U, y0 - size * 1.05, 68 * U, 7 * U, 3.5 * U); g.fill();
      g.shadowColor = 'rgba(0,0,0,0.75)'; g.shadowBlur = 22 * U; g.fillStyle = '#ffffff';
      lines.forEach((l, i) => g.fillText(l, RW / 2, y0 + i * size * 1.12));
      g.shadowBlur = 0; g.globalAlpha = 1;
    }
  }
  if (F.captions !== 'off') {
    let ch = null; for (const c of CHUNKS) if (t >= c[0].a - 0.05 && t <= c[c.length - 1].b + 0.25) ch = c;
    if (ch) {
      const size = Math.round(54 * U); g.font = '800 ' + size + 'px ' + FONT; const y = F.captions === 'middle' ? RH * 0.52 : RH * (F.H >= F.W ? 0.735 : 0.82);
      const widths = ch.map((w) => g.measureText(w.w).width), gap = size * 0.3, totalW = widths.reduce((s, x) => s + x, 0) + gap * (ch.length - 1);
      const a = seg(t, ch[0].a - 0.05, ch[0].a + 0.06) * (1 - seg(t, ch[ch.length - 1].b + 0.12, ch[ch.length - 1].b + 0.25));
      g.globalAlpha = a; g.fillStyle = 'rgba(6,8,12,0.58)'; rr(g, RW / 2 - totalW / 2 - size * 0.45, y - size * 0.78, totalW + size * 0.9, size * 1.56, size * 0.32); g.fill();
      let x = RW / 2 - totalW / 2; g.textAlign = 'left';
      ch.forEach((w, i) => {
        const live = t >= w.a - 0.03 && t < (ch[i + 1] ? ch[i + 1].a - 0.03 : w.b + 0.25);
        if (live) { g.fillStyle = F.accent; rr(g, x - size * 0.12, y - size * 0.58, widths[i] + size * 0.24, size * 1.16, size * 0.2); g.fill(); }
        g.fillStyle = live ? '#0b0f14' : (t >= w.a - 0.03 ? '#ffffff' : 'rgba(255,255,255,0.55)'); g.fillText(w.w, x, y + size * 0.04); x += widths[i] + gap;
      });
      g.globalAlpha = 1;
    }
  }
  ov.t.needsUpdate = true;
}

// ------------------------------------------------------------------ post: accumulate, bloom, ONE grade
const addQ = quad(new THREE.ShaderMaterial({ uniforms: { tex: { value: null }, w: { value: 1 } }, vertexShader: VERT,
  fragmentShader: 'uniform sampler2D tex; uniform float w; varying vec2 vUv; void main(){ gl_FragColor = vec4(texture2D(tex, vUv).rgb * w, 1.0); }',
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation, depthTest: false, depthWrite: false, transparent: true }));
const LV = 5, levels = []; for (let i = 0; i < LV; i++) levels.push(new THREE.WebGLRenderTarget(Math.max(2, RW >> (i + 1)), Math.max(2, RH >> (i + 1)), Object.assign({ minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }, HF)));
const brightQ = quad(new THREE.ShaderMaterial({ uniforms: { tex: { value: accum.texture }, px: { value: new THREE.Vector2() } }, vertexShader: VERT,
  fragmentShader: ['uniform sampler2D tex; uniform vec2 px; varying vec2 vUv;',
    'vec3 s(vec2 o){ vec3 c = texture2D(tex, vUv + o * px).rgb; float l = max(c.r, max(c.g, c.b)); return c * smoothstep(0.85, 1.6, l); }',
    'void main(){ gl_FragColor = vec4((s(vec2(-1.0,-1.0)) + s(vec2(1.0,-1.0)) + s(vec2(-1.0,1.0)) + s(vec2(1.0,1.0))) * 0.25, 1.0); }'].join('\n'), depthTest: false, depthWrite: false }));
const downQ = quad(new THREE.ShaderMaterial({ uniforms: { tex: { value: null }, px: { value: new THREE.Vector2() } }, vertexShader: VERT,
  fragmentShader: ['uniform sampler2D tex; uniform vec2 px; varying vec2 vUv;',
    'void main(){ vec3 c = texture2D(tex, vUv).rgb * 4.0 + texture2D(tex, vUv + vec2(-1.0,-1.0) * px).rgb + texture2D(tex, vUv + vec2(1.0,-1.0) * px).rgb + texture2D(tex, vUv + vec2(-1.0,1.0) * px).rgb + texture2D(tex, vUv + vec2(1.0,1.0) * px).rgb;',
    ' gl_FragColor = vec4(c / 8.0, 1.0); }'].join('\n'), depthTest: false, depthWrite: false }));
const upQ = quad(new THREE.ShaderMaterial({ uniforms: { tex: { value: null }, px: { value: new THREE.Vector2() } }, vertexShader: VERT,
  fragmentShader: ['uniform sampler2D tex; uniform vec2 px; varying vec2 vUv;',
    'void main(){ vec3 c = vec3(0.0);',
    ' c += texture2D(tex, vUv + vec2(-1.0, 0.0) * px).rgb * 2.0 + texture2D(tex, vUv + vec2(1.0, 0.0) * px).rgb * 2.0 + texture2D(tex, vUv + vec2(0.0, -1.0) * px).rgb * 2.0 + texture2D(tex, vUv + vec2(0.0, 1.0) * px).rgb * 2.0;',
    ' c += texture2D(tex, vUv + vec2(-1.0, -1.0) * px).rgb + texture2D(tex, vUv + vec2(1.0, -1.0) * px).rgb + texture2D(tex, vUv + vec2(-1.0, 1.0) * px).rgb + texture2D(tex, vUv + vec2(1.0, 1.0) * px).rgb;',
    ' c += texture2D(tex, vUv).rgb * 4.0; gl_FragColor = vec4(c / 16.0, 1.0); }'].join('\n'),
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation, transparent: true, depthTest: false, depthWrite: false }));
function bloom() {
  brightQ.mat.uniforms.px.value.set(1 / RW, 1 / RH); brightQ.draw(levels[0]);
  for (let i = 1; i < LV; i++) { downQ.mat.uniforms.tex.value = levels[i - 1].texture; downQ.mat.uniforms.px.value.set(1 / levels[i - 1].width, 1 / levels[i - 1].height); downQ.draw(levels[i]); }
  renderer.autoClear = false;
  for (let i = LV - 1; i > 0; i--) { upQ.mat.uniforms.tex.value = levels[i].texture; upQ.mat.uniforms.px.value.set(1 / levels[i].width, 1 / levels[i].height); upQ.draw(levels[i - 1]); }
  renderer.autoClear = true;
}
const gradeQ = quad(new THREE.ShaderMaterial({ uniforms: { tex: { value: accum.texture }, glow: { value: levels[0].texture }, ov: { value: ov.t }, seed: { value: 0 }, exposure: { value: 1 }, grain: { value: F.grain }, bloomK: { value: 0.22 }, aspect: { value: RW / RH } }, vertexShader: VERT,
  fragmentShader: ['uniform sampler2D tex, glow, ov; uniform float seed, exposure, grain, bloomK, aspect; varying vec2 vUv;',
    'float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + seed) * 43758.5453); }',
    'vec3 aces(vec3 x){ return clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }',
    'vec3 toSrgb(vec3 c){ return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }',
    'void main(){',
    ' vec2 d = vUv - 0.5; float ca = dot(d, d) * 0.007;',
    ' vec3 c = vec3(texture2D(tex, vUv + d * ca).r, texture2D(tex, vUv).g, texture2D(tex, vUv - d * ca).b);',
    ' c += texture2D(glow, vUv).rgb * bloomK;',
    ' c = aces(c * exposure);',
    ' vec2 dv = d * vec2(aspect < 1.0 ? 1.0 : aspect, aspect < 1.0 ? 1.0 / aspect : 1.0) * 0.75;',
    ' c *= mix(1.0, 0.62, smoothstep(0.32, 0.95, length(dv) * 1.35));',
    ' c = toSrgb(c);',
    ' c += (h(vUv * 1000.0) - 0.5) * grain * (1.0 - 0.55 * dot(c, vec3(0.333)));',
    ' vec4 o = texture2D(ov, vUv); c = mix(c, o.rgb, o.a);',
    ' gl_FragColor = vec4(c, 1.0); }'].join('\n'), depthTest: false, depthWrite: false }));

function renderAt(t, n) {
  n = Math.max(1, n | 0);
  drawTextures(t); drawOverlay(t);
  renderer.setRenderTarget(accum); renderer.setClearColor(0x000000, 1); renderer.clear();
  for (let k = 0; k < n; k++) {
    const ts = n === 1 ? t : clamp(t + ((k + 0.5) / n - 0.5) * SHUTTER, 0, F.total);   // sub-frames spread over the shutter -> motion blur
    pose(ts); shoot(ts, k, n); lights(k, n);
    renderer.setRenderTarget(rt); renderer.render(scene, camera);
    addQ.mat.uniforms.tex.value = rt.texture; addQ.mat.uniforms.w.value = 1 / n;
    renderer.setRenderTarget(accum); renderer.autoClear = false; addQ.draw(accum); renderer.autoClear = true;
  }
  bloom();
  gradeQ.mat.uniforms.seed.value = (t * F.fps) % 97;
  gradeQ.mat.uniforms.exposure.value = F.exposure * lerp(0.35, 1, smooth(seg(t, 0, 0.3))) * (1 - smooth(seg(t, F.total - 0.35, F.total)));
  gradeQ.draw(null);
  renderer.getContext().finish();
  return true;
}
window.renderAt = renderAt; window.total = F.total;
window.heapMb = () => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : 0);
const gl = renderer.getContext(), dbg = gl.getExtension('WEBGL_debug_renderer_info');
window.gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown';
await document.fonts.ready;
renderAt(0.5, 1);                                       // compile every shader before the first timed frame
window.ready = true;
`;
