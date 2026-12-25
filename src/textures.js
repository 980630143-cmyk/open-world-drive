// Loads CC0 Poly Haven PBR textures & HDRI, and generates high-detail
// architectural facade, road-marking, highway-sign, and organic foliage textures.
import * as THREE from 'three';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { mulberry32 } from './noise.js';

function configureTex(tex, { srgb = false, repeat = [1, 1], aniso = 8 } = {}) {
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat[0], repeat[1]);
  tex.anisotropy = aniso;
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export async function loadAssets(renderer, onProgress) {
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const texLoader = new THREE.TextureLoader();
  const hdrLoader = new HDRLoader();

  const files = [
    ['asphalt_diff', './assets/asphalt_diff.jpg', true],
    ['asphalt_nor', './assets/asphalt_nor.jpg', false],
    ['asphalt_rough', './assets/asphalt_rough.jpg', false],
    ['grass_diff', './assets/grass_diff.jpg', true],
    ['grass_nor', './assets/grass_nor.jpg', false],
    ['grass_rough', './assets/grass_rough.jpg', false],
    ['rock_diff', './assets/rock_diff.jpg', true],
    ['rock_nor', './assets/rock_nor.jpg', false],
    ['rock_rough', './assets/rock_rough.jpg', false],
    ['sidewalk_diff', './assets/sidewalk_diff.jpg', true],
    ['sidewalk_nor', './assets/sidewalk_nor.jpg', false],
    ['sidewalk_rough', './assets/sidewalk_rough.jpg', false],
    ['ferrari_ao', './assets/ferrari_ao.png', false],
  ];

  let done = 0;
  const total = files.length + 1;
  const bump = (label) => { done++; onProgress?.(done / total, label); };

  const tex = {};
  await Promise.all(files.map(async ([key, url, srgb]) => {
    const t = await texLoader.loadAsync(url);
    tex[key] = configureTex(t, { srgb, aniso });
    bump(`加载贴图 (${done}/${total})`);
  }));

  const envTex = await hdrLoader.loadAsync('./assets/sky.hdr');
  envTex.mapping = THREE.EquirectangularReflectionMapping;
  bump('加载天空环境光');

  // Synthesize road textures by compositing crisp lane markings onto the real asphalt photo
  const roadTex = {
    highway: makeRoadTexture(tex.asphalt_diff.image, 'highway', aniso),
    avenue: makeRoadTexture(tex.asphalt_diff.image, 'avenue', aniso),
    mountain: makeRoadTexture(tex.asphalt_diff.image, 'mountain', aniso),
  };

  // Architectural building facades (diffuse + roughness + bump)
  const facades = [
    makeGlassFacade(aniso, { seed: 11, tint: '#2a3d52', frame: '#2a3038', warmBias: 0.25 }),
    makeGlassFacade(aniso, { seed: 27, tint: '#3b4d5a', frame: '#6e7680', warmBias: 0.15 }),
    makeConcreteFacade(aniso, { seed: 43, wall: '#c9c2b5', trim: '#9c9589', win: '#1d2b38' }),
    makeConcreteFacade(aniso, { seed: 61, wall: '#9f9d98', trim: '#787773', win: '#22303c' }),
    makeBrickFacade(aniso, { seed: 89, base: [138, 86, 68] }),
  ];

  const lobbyMat = makeLobbyFacade(aniso);

  const foliage = {
    pine: makePineBranchTexture(aniso),
    leaf: makeBroadleafTexture(aniso),
    bark: makeBarkTexture(aniso),
    waterNor: makeWaterNormalTexture(aniso),
  };

  return { tex, envTex, roadTex, facades, lobbyMat, foliage, aniso };
}

// ------------------------------------------------------------------ road markings baked over real asphalt
function makeRoadTexture(asphaltImg, kind, aniso) {
  const W = 1024, H = 1024;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');

  // Tile the photographed asphalt across the surface
  g.drawImage(asphaltImg, 0, 0, W, H);
  // Subtle darkening in wheel tracks for real worn road feel
  const darken = (u, w, a) => {
    const gr = g.createLinearGradient((u - w) * W, 0, (u + w) * W, 0);
    gr.addColorStop(0, 'rgba(0,0,0,0)');
    gr.addColorStop(0.5, `rgba(12,14,16,${a})`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect((u - w) * W, 0, w * 2 * W, H);
  };

  // Slight dark road tint so asphalt looks fresh & realistic under bright HDRI sun
  g.fillStyle = 'rgba(18, 20, 24, 0.30)';
  g.fillRect(0, 0, W, H);

  if (kind === 'highway') {
    for (const u of [0.16, 0.36, 0.64, 0.84]) darken(u, 0.06, 0.18);
    // White solid edge lines
    paintLine(g, W * 0.045, 0, W * 0.012, H, '#e5e7e9', 0.88);
    paintLine(g, W * 0.943, 0, W * 0.012, H, '#e5e7e9', 0.88);
    // Double yellow median
    paintLine(g, W * 0.486, 0, W * 0.010, H, '#e3ad24', 0.92);
    paintLine(g, W * 0.504, 0, W * 0.010, H, '#e3ad24', 0.92);
    // White dashed lane dividers
    paintDashed(g, W * 0.268, W * 0.010, H, 2, 0.42, '#e5e7e9', 0.84);
    paintDashed(g, W * 0.722, W * 0.010, H, 2, 0.42, '#e5e7e9', 0.84);
  } else if (kind === 'avenue') {
    for (const u of [0.27, 0.73]) darken(u, 0.09, 0.16);
    paintLine(g, W * 0.05, 0, W * 0.014, H, '#e5e7e9', 0.85);
    paintLine(g, W * 0.936, 0, W * 0.014, H, '#e5e7e9', 0.85);
    paintLine(g, W * 0.484, 0, W * 0.012, H, '#e3ad24', 0.90);
    paintLine(g, W * 0.504, 0, W * 0.012, H, '#e3ad24', 0.90);
  } else {
    // Mountain / scenic 2-lane road
    for (const u of [0.28, 0.72]) darken(u, 0.10, 0.15);
    paintLine(g, W * 0.06, 0, W * 0.016, H, '#dcded8', 0.78);
    paintLine(g, W * 0.924, 0, W * 0.016, H, '#dcded8', 0.78);
    paintDashed(g, W * 0.491, W * 0.018, H, 2, 0.46, '#e3ad24', 0.88);
  }

  const t = new THREE.CanvasTexture(c);
  return configureTex(t, { srgb: true, aniso });
}

function paintLine(g, x, y, w, h, color, alpha) {
  g.save();
  g.globalAlpha = alpha;
  g.fillStyle = color;
  g.fillRect(x, y, w, h);
  g.restore();
}
function paintDashed(g, x, w, H, count, duty, color, alpha) {
  g.save();
  g.globalAlpha = alpha;
  g.fillStyle = color;
  const step = H / count;
  for (let i = 0; i < count; i++) g.fillRect(x, i * step + step * (1 - duty) * 0.5, w, step * duty);
  g.restore();
}

// ------------------------------------------------------------------ realistic building facades
function makeGlassFacade(aniso, { seed, tint, frame, warmBias }) {
  const rnd = mulberry32(seed);
  const W = 512, H = 512;
  const cDiff = document.createElement('canvas'); cDiff.width = W; cDiff.height = H;
  const cRough = document.createElement('canvas'); cRough.width = W; cRough.height = H;
  const cMetal = document.createElement('canvas'); cMetal.width = W; cMetal.height = H;
  const gd = cDiff.getContext('2d'), gr = cRough.getContext('2d'), gm = cMetal.getContext('2d');

  gd.fillStyle = frame; gd.fillRect(0, 0, W, H);
  gr.fillStyle = '#909090'; gr.fillRect(0, 0, W, H);
  gm.fillStyle = '#c8c8c8'; gm.fillRect(0, 0, W, H);

  const cols = 8, rows = 4;
  const cw = W / cols, rh = H / rows;
  for (let r = 0; r < rows; r++) {
    // Spandrel / floor slab band
    gd.fillStyle = '#1e242c';
    gd.fillRect(0, r * rh, W, rh * 0.24);
    gr.fillStyle = '#606060';
    gr.fillRect(0, r * rh, W, rh * 0.24);
    gm.fillStyle = '#707070';
    gm.fillRect(0, r * rh, W, rh * 0.24);

    for (let c = 0; c < cols; c++) {
      const x = c * cw + 4, y = r * rh + rh * 0.26, pw = cw - 8, ph = rh * 0.70;
      const v = rnd();
      const grad = gd.createLinearGradient(x, y, x, y + ph);
      // Interior depth: ceiling brighter, lower desk area darker, some blinds drawn
      const lit = v < warmBias;
      grad.addColorStop(0, lit ? '#8a8272' : tint);
      grad.addColorStop(0.45, lit ? '#525861' : '#1b2836');
      grad.addColorStop(1, '#0e161f');
      gd.fillStyle = grad;
      gd.fillRect(x, y, pw, ph);

      // Occasional horizontal Venetian blind partway down
      if (rnd() < 0.35) {
        const bh = ph * (0.2 + rnd() * 0.45);
        gd.fillStyle = 'rgba(185,190,195,0.22)';
        gd.fillRect(x + 1, y + 1, pw - 2, bh);
      }

      // Glass is smooth & reflective (low roughness)
      gr.fillStyle = '#181818';
      gr.fillRect(x, y, pw, ph);
      gm.fillStyle = '#383838';
      gm.fillRect(x, y, pw, ph);
    }
  }
  const map = configureTex(new THREE.CanvasTexture(cDiff), { srgb: true, aniso });
  const roughnessMap = configureTex(new THREE.CanvasTexture(cRough), { aniso });
  const metalnessMap = configureTex(new THREE.CanvasTexture(cMetal), { aniso });
  return new THREE.MeshStandardMaterial({
    map, roughnessMap, metalnessMap, roughness: 0.9, metalness: 0.75, envMapIntensity: 1.35,
  });
}

function makeConcreteFacade(aniso, { seed, wall, trim, win }) {
  const rnd = mulberry32(seed);
  const W = 512, H = 512;
  const cDiff = document.createElement('canvas'); cDiff.width = W; cDiff.height = H;
  const cRough = document.createElement('canvas'); cRough.width = W; cRough.height = H;
  const gd = cDiff.getContext('2d'), gr = cRough.getContext('2d');

  gd.fillStyle = wall; gd.fillRect(0, 0, W, H);
  gr.fillStyle = '#dcdcdc'; gr.fillRect(0, 0, W, H);

  // Subtle concrete panel weathering & seams
  for (let i = 0; i < 600; i++) {
    const a = 0.03 + rnd() * 0.05;
    gd.fillStyle = rnd() < 0.5 ? `rgba(0,0,0,${a})` : `rgba(255,255,255,${a})`;
    gd.fillRect(rnd() * W, rnd() * H, 12 + rnd() * 50, 8 + rnd() * 35);
  }
  const cols = 6, rows = 4;
  const cw = W / cols, rh = H / rows;
  for (let r = 0; r < rows; r++) {
    gd.fillStyle = trim;
    gd.fillRect(0, r * rh, W, 10);
    gd.fillStyle = 'rgba(0,0,0,0.14)';
    gd.fillRect(0, r * rh + 10, W, 4);
    for (let c = 0; c < cols; c++) {
      const x = c * cw + 12, y = r * rh + 24, pw = cw - 24, ph = rh - 44;
      // Recessed shadow frame
      gd.fillStyle = '#33383e'; gd.fillRect(x - 3, y - 3, pw + 6, ph + 6);
      const lit = rnd() < 0.22;
      const grad = gd.createLinearGradient(x, y, x, y + ph);
      grad.addColorStop(0, lit ? '#7a7464' : win);
      grad.addColorStop(1, '#101820');
      gd.fillStyle = grad; gd.fillRect(x, y, pw, ph);
      // Mullion crossbar
      gd.fillStyle = '#434950';
      gd.fillRect(x + pw * 0.5 - 1.5, y, 3, ph);
      // Window sill
      gd.fillStyle = trim; gd.fillRect(x - 5, y + ph + 2, pw + 10, 6);
      // Reflective glass roughness
      gr.fillStyle = '#1c1c1c'; gr.fillRect(x, y, pw, ph);
    }
  }
  const map = configureTex(new THREE.CanvasTexture(cDiff), { srgb: true, aniso });
  const roughnessMap = configureTex(new THREE.CanvasTexture(cRough), { aniso });
  return new THREE.MeshStandardMaterial({
    map, roughnessMap, roughness: 0.95, metalness: 0.15, envMapIntensity: 0.9,
  });
}

function makeBrickFacade(aniso, { seed, base }) {
  const rnd = mulberry32(seed);
  const W = 512, H = 512;
  const cDiff = document.createElement('canvas'); cDiff.width = W; cDiff.height = H;
  const cRough = document.createElement('canvas'); cRough.width = W; cRough.height = H;
  const gd = cDiff.getContext('2d'), gr = cRough.getContext('2d');

  gd.fillStyle = '#a9a297'; gd.fillRect(0, 0, W, H); // mortar
  gr.fillStyle = '#e5e5e5'; gr.fillRect(0, 0, W, H);
  const bh = 8, bw = 20;
  for (let y = 0; y < H; y += bh) {
    const off = ((y / bh) % 2) * (bw / 2);
    for (let x = -bw; x < W + bw; x += bw) {
      const dv = (rnd() - 0.5) * 34;
      gd.fillStyle = `rgb(${Math.round(base[0] + dv)},${Math.round(base[1] + dv * 0.7)},${Math.round(base[2] + dv * 0.6)})`;
      gd.fillRect(x + off + 1, y + 1, bw - 2, bh - 2);
    }
  }
  const cols = 4, rows = 4;
  const cw = W / cols, rh = H / rows;
  for (let r = 0; r < rows; r++) {
    gd.fillStyle = '#b4aca0'; gd.fillRect(0, r * rh, W, 6);
    for (let c = 0; c < cols; c++) {
      const x = c * cw + 26, y = r * rh + 24, pw = cw - 52, ph = rh - 44;
      gd.fillStyle = '#d2cbc0'; gd.fillRect(x - 4, y - 8, pw + 8, 8); // lintel
      gd.fillStyle = '#d2cbc0'; gd.fillRect(x - 6, y + ph, pw + 12, 8); // sill
      gd.fillStyle = '#e4e2dc'; gd.fillRect(x - 2, y - 2, pw + 4, ph + 4);
      const grad = gd.createLinearGradient(x, y, x, y + ph);
      grad.addColorStop(0, rnd() < 0.25 ? '#6e6a5c' : '#1b2733');
      grad.addColorStop(1, '#0e151d');
      gd.fillStyle = grad; gd.fillRect(x + 2, y + 2, pw - 4, ph - 4);
      gd.fillStyle = '#dedbd4';
      gd.fillRect(x + pw / 2 - 1.5, y, 3, ph);
      gd.fillRect(x, y + ph * 0.45, pw, 3);
      gr.fillStyle = '#202020'; gr.fillRect(x + 2, y + 2, pw - 4, ph - 4);
    }
  }
  const map = configureTex(new THREE.CanvasTexture(cDiff), { srgb: true, aniso });
  const roughnessMap = configureTex(new THREE.CanvasTexture(cRough), { aniso });
  return new THREE.MeshStandardMaterial({
    map, roughnessMap, roughness: 0.96, metalness: 0.08, envMapIntensity: 0.75,
  });
}

// ------------------------------------------------------------------ highway gantry sign texture
export function makeHighwaySign(cnText, enText, arrows = '↓   ↓', aniso = 4) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 192;
  const g = c.getContext('2d');
  g.fillStyle = '#0e6238'; g.fillRect(0, 0, 512, 192);
  g.strokeStyle = '#f2f4f2'; g.lineWidth = 8; g.strokeRect(10, 10, 492, 172);
  g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = 'bold 54px "PingFang SC", "Microsoft YaHei", sans-serif';
  g.fillText(cnText, 256, 68);
  g.font = '600 24px sans-serif';
  g.fillStyle = '#dceee2';
  g.fillText(enText, 256, 118);
  g.font = 'bold 34px sans-serif';
  g.fillStyle = '#ffffff';
  g.fillText(arrows, 256, 156);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  return t;
}

function makeLobbyFacade(aniso) {
  const rnd = mulberry32(707);
  const W = 512, H = 256;
  const cDiff = document.createElement('canvas'); cDiff.width = W; cDiff.height = H;
  const cRough = document.createElement('canvas'); cRough.width = W; cRough.height = H;
  const gd = cDiff.getContext('2d'), gr = cRough.getContext('2d');

  // Granite stone street-level pilasters & cornice
  gd.fillStyle = '#484c52'; gd.fillRect(0, 0, W, H);
  gr.fillStyle = '#b5b5b5'; gr.fillRect(0, 0, W, H);
  gd.fillStyle = '#60656d'; gd.fillRect(0, 0, W, 24); // top fascia
  gd.fillStyle = '#33363b'; gd.fillRect(0, H - 16, W, 16); // stone plinth

  const bays = 4, bw = W / bays;
  for (let b = 0; b < bays; b++) {
    const x = b * bw + 14, y = 32, pw = bw - 28, ph = H - 52;
    const warm = rnd() < 0.55;
    const grad = gd.createLinearGradient(x, y, x, y + ph);
    grad.addColorStop(0, warm ? '#5b564a' : '#263240');
    grad.addColorStop(0.55, warm ? '#3b3730' : '#18222d');
    grad.addColorStop(1, '#10151b');
    gd.fillStyle = grad; gd.fillRect(x, y, pw, ph);
    // Subtle warm ceiling strip light inside lobby
    if (warm) {
      gd.fillStyle = 'rgba(235, 212, 168, 0.35)';
      gd.fillRect(x + 10, y + 10, pw - 20, 7);
    }
    // Thin vertical aluminum glass mullions
    gd.fillStyle = '#2c3138';
    gd.fillRect(x + pw * 0.5 - 2, y, 4, ph);
    gd.fillRect(x, y + ph * 0.25, pw, 3);
    gr.fillStyle = '#141414'; gr.fillRect(x, y, pw, ph);
  }
  const map = configureTex(new THREE.CanvasTexture(cDiff), { srgb: true, aniso });
  const roughnessMap = configureTex(new THREE.CanvasTexture(cRough), { aniso });
  return new THREE.MeshStandardMaterial({
    map, roughnessMap, roughness: 0.9, metalness: 0.25, envMapIntensity: 1.25,
  });
}

// ------------------------------------------------------------------ organic foliage & bark & water normal
function makePineBranchTexture(aniso) {
  const rnd = mulberry32(512);
  const S = 512;
  const c = document.createElement('canvas'); c.width = S; c.height = S;
  const g = c.getContext('2d');
  g.clearRect(0, 0, S, S);
  g.fillStyle = '#382a1e';
  g.fillRect(S * 0.486, S * 0.14, S * 0.028, S * 0.84);
  const tiers = 20;
  for (let t = 0; t < tiers; t++) {
    const f = t / (tiers - 1);
    const y = S * (0.06 + f * 0.86);
    const half = S * (0.04 + Math.pow(f, 0.86) * 0.43 * (0.86 + 0.28 * Math.sin(t * 2.1)));
    const count = 26 + Math.floor(f * 75);
    for (let i = 0; i < count; i++) {
      const px = S * 0.5 + (rnd() - 0.5) * 2 * half;
      const py = y + (rnd() - 0.5) * 24 + Math.abs(px - S * 0.5) * 0.22;
      const ang = (px < S * 0.5 ? Math.PI : 0) + (rnd() - 0.5) * 1.2;
      const len = 12 + rnd() * 24;
      const shade = 0.62 + (1 - f) * 0.34 + (rnd() - 0.5) * 0.24;
      const R = Math.round(30 * shade), G = Math.round(62 * shade), B = Math.round(32 * shade);
      g.strokeStyle = `rgb(${R},${G},${B})`;
      g.lineWidth = 2.6 + rnd() * 3.4;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(px, py);
      g.lineTo(px + Math.cos(ang) * len, py + Math.sin(ang) * len + 6);
      g.stroke();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  return t;
}

function makeBroadleafTexture(aniso) {
  const rnd = mulberry32(909);
  const S = 512;
  const c = document.createElement('canvas'); c.width = S; c.height = S;
  const g = c.getContext('2d');
  g.clearRect(0, 0, S, S);
  // Branches reaching into irregular sub-lobes (not a circle!)
  const lobes = [
    [0.50, 0.32, 0.21], [0.30, 0.48, 0.19], [0.71, 0.45, 0.18],
    [0.42, 0.58, 0.18], [0.60, 0.60, 0.17], [0.35, 0.30, 0.14], [0.65, 0.28, 0.14],
  ];
  g.strokeStyle = '#433324'; g.lineWidth = 8;
  for (const [lx, ly] of lobes) {
    g.beginPath(); g.moveTo(S * 0.5, S * 0.90);
    g.lineTo(S * lx, S * ly); g.stroke();
  }
  for (const [lx, ly, lr] of lobes) {
    for (let i = 0; i < 155; i++) {
      const a = rnd() * Math.PI * 2;
      const rad = Math.sqrt(rnd()) * S * lr;
      const x = S * lx + Math.cos(a) * rad;
      const y = S * ly + Math.sin(a) * rad * 0.88;
      const lift = 1 - y / S;
      const s = 0.58 + lift * 0.44 + (rnd() - 0.5) * 0.28;
      const R = Math.round(44 * s), G = Math.round(80 * s), B = Math.round(36 * s);
      g.fillStyle = `rgb(${R},${G},${B})`;
      g.save();
      g.translate(x, y);
      g.rotate(rnd() * Math.PI);
      g.beginPath();
      g.ellipse(0, 0, 11 + rnd() * 9, 5 + rnd() * 6, 0, 0, Math.PI * 2);
      g.fill();
      g.restore();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  return t;
}

function makeBarkTexture(aniso) {
  const rnd = mulberry32(314);
  const c = document.createElement('canvas'); c.width = 256; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#4d3b2c'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 220; i++) {
    const v = rnd() < 0.5 ? 'rgba(20,14,10,0.28)' : 'rgba(130,108,88,0.22)';
    g.fillStyle = v;
    g.fillRect(rnd() * 256, rnd() * 256, 2 + rnd() * 5, 25 + rnd() * 90);
  }
  return configureTex(new THREE.CanvasTexture(c), { srgb: true, repeat: [1, 3], aniso });
}

function makeWaterNormalTexture(aniso) {
  const S = 256;
  const c = document.createElement('canvas'); c.width = S; c.height = S;
  const g = c.getContext('2d');
  const img = g.createImageData(S, S);
  const d = img.data;
  const h = (x, y) => {
    const u = (x / S) * Math.PI * 2, v = (y / S) * Math.PI * 2;
    return Math.sin(u * 3 + v * 2) * 0.35 + Math.cos(u * 5 - v * 4) * 0.25 +
           Math.sin(u * 9 + v * 7) * 0.15 + Math.cos(u * 13 - v * 11) * 0.10;
  };
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (h((x + 1) % S, y) - h((x + S - 1) % S, y)) * 2.2;
      const dy = (h(x, (y + 1) % S) - h(x, (y + S - 1) % S)) * 2.2;
      const nx = -dx, ny = -dy, nz = 1;
      const L = Math.hypot(nx, ny, nz);
      const idx = (y * S + x) * 4;
      d[idx] = Math.round((nx / L * 0.5 + 0.5) * 255);
      d[idx + 1] = Math.round((ny / L * 0.5 + 0.5) * 255);
      d[idx + 2] = Math.round((nz / L * 0.5 + 0.5) * 255);
      d[idx + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return configureTex(new THREE.CanvasTexture(c), { repeat: [22, 22], aniso });
}
