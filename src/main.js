// Entry point: Three.js PBR renderer + HDRI sky + moving sun shadow frustum +
// Cannon-es physics world + player Ferrari + AI traffic + HUD & controls.
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { loadAssets } from './textures.js';
import { buildWorld } from './world.js';
import { createPlayerCar } from './car.js';
import { buildTraffic } from './traffic.js';
import { createAudio } from './audio.js';
import { createHUD } from './hud.js';

const loadBar = document.getElementById('loadbar');
const loadTxt = document.getElementById('loadtxt');
const loadingEl = document.getElementById('loading');
const startBtn = document.getElementById('startBtn');

function setProgress(pct, text) {
  loadBar.style.width = `${Math.round(pct * 100)}%`;
  if (text) loadTxt.textContent = text;
}

async function init() {
  const canvas = document.getElementById('c');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.94;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0xc4d3e3, 0.00046);

  const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.25, 2200);

  // Load real PBR textures & HDRI sky
  const assets = await loadAssets(renderer, (p, msg) => setProgress(p * 0.72, msg));
  scene.environment = assets.envTex;
  scene.background = assets.envTex;
  scene.backgroundBlurriness = 0.015;

  // Directional sunlight + hemisphere fill
  const sun = new THREE.DirectionalLight(0xfff4e2, 2.25);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 360;
  const SD = 95;
  sun.shadow.camera.left = -SD; sun.shadow.camera.right = SD;
  sun.shadow.camera.top = SD; sun.shadow.camera.bottom = -SD;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);

  const hemi = new THREE.HemisphereLight(0xbcd4f0, 0x4d5446, 0.45);
  scene.add(hemi);

  // Physics world
  setProgress(0.78, '构建 2.4km 开放世界与路网…');
  const physWorld = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.81, 0) });
  physWorld.broadphase = new CANNON.SAPBroadphase(physWorld);
  physWorld.defaultContactMaterial.friction = 0.2;
  physWorld.defaultContactMaterial.restitution = 0.15;

  const world = buildWorld(scene, physWorld, assets);

  // Player Ferrari
  const car = await createPlayerCar(scene, physWorld, assets, setProgress);
  const traffic = buildTraffic(scene, physWorld);
  const audio = createAudio();
  const hud = createHUD(world.buildings);

  // Collision thump sound when chassis hits buildings / guardrails / traffic
  let crashCooldown = 0;
  car.body.addEventListener('collide', (e) => {
    if (crashCooldown > 0) return;
    const impact = Math.abs(e.contact.getImpactVelocityAlongNormal());
    if (impact > 4.5) {
      audio.playCrash(Math.min(1, impact / 18));
      crashCooldown = 0.35;
    }
  });

  setProgress(1, '准备就绪 — 市中心 · 环城高速 · 盘山公路 · 镜湖');
  startBtn.classList.remove('hidden');

  // Input state
  const input = { up: false, down: false, left: false, right: false, handbrake: false };
  const KEYMAP = {
    KeyW: 'up', ArrowUp: 'up',
    KeyS: 'down', ArrowDown: 'down',
    KeyA: 'left', ArrowLeft: 'left',
    KeyD: 'right', ArrowRight: 'right',
    Space: 'handbrake',
  };
  let started = false;

  function begin() {
    if (started) return;
    started = true;
    loadingEl.classList.add('hidden');
    hud.show();
    audio.start();
    hud.showToast('自由探索：向北直行上环城高速，东北盘山公路，西南镜湖');
  }
  startBtn.addEventListener('click', begin);

  window.addEventListener('keydown', (e) => {
    if (!started && (e.code === 'Enter' || e.code === 'Space')) { begin(); e.preventDefault(); return; }
    if (KEYMAP[e.code]) { input[KEYMAP[e.code]] = true; e.preventDefault(); }
    if (!started) return;
    if (e.code === 'KeyC') hud.showToast(`视角：${car.cycleCamera()}`);
    if (e.code === 'KeyR') { car.resetToNearestRoad(); hud.showToast('已复位至最近道路'); }
    if (e.code === 'KeyM') hud.showToast(audio.toggleMute() ? '🔇 已静音' : '🔊 声音已开启');
    if (e.code === 'KeyH') hud.toggleHelp();
    const LANDMARKS = {
      Digit1: [3.5, 45, 0, '市中心大道'],
      Digit2: [150, 52, 0, '漂移广场'],
      Digit3: [3.5, -425, 0, '环城高速入口'],
      Digit4: [785, -720, -0.78, '盘山公路'],
      Digit5: [-670, 665, 0.55, '镜湖湖滨路'],
    };
    if (LANDMARKS[e.code]) {
      const [lx, lz, lh, name] = LANDMARKS[e.code];
      car.placeAt(lx, lz, lh);
      hud.showToast(`📍 已传送至 ${name}`);
    }
  });
  window.addEventListener('keyup', (e) => {
    if (KEYMAP[e.code]) { input[KEYMAP[e.code]] = false; e.preventDefault(); }
  });
  window.addEventListener('blur', () => {
    for (const k in input) input[k] = false;
  });

  // Mobile / tablet touch controls
  const touchEl = document.getElementById('touch');
  const isTouch = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || ('ontouchstart' in window);
  if (isTouch && touchEl) {
    touchEl.classList.remove('hidden');
    touchEl.querySelectorAll('[data-k]').forEach((btn) => {
      const k = btn.dataset.k;
      const on = (e) => { e.preventDefault(); input[k] = true; btn.classList.add('on'); try { btn.setPointerCapture(e.pointerId); } catch {} };
      const off = (e) => { e.preventDefault(); input[k] = false; btn.classList.remove('on'); };
      btn.addEventListener('pointerdown', on);
      btn.addEventListener('pointerup', off);
      btn.addEventListener('pointercancel', off);
      btn.addEventListener('lostpointercapture', off);
    });
    touchEl.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (btn.dataset.act === 'cam') hud.showToast(`视角：${car.cycleCamera()}`);
        if (btn.dataset.act === 'reset') { car.resetToNearestRoad(); hud.showToast('已复位至最近道路'); }
      });
    });
  }

  // Mouse drag to orbit camera around the car
  let dragging = false, lastX = 0, lastY = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (!started) return;
    dragging = true; lastX = e.clientX; lastY = e.clientY;
  });
  window.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    car.orbit(e.clientX - lastX, e.clientY - lastY);
    lastX = e.clientX; lastY = e.clientY;
  });
  window.addEventListener('pointerup', () => { dragging = false; });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // Fixed-step loop
  const sunDir = new THREE.Vector3(0.58, 0.72, 0.38).normalize();
  const FIXED_DT = 1 / 60;
  let prev = performance.now();
  let acc = 0;

  // Expose debug handle for automated inspection/testing
  window.__GAME__ = { car, traffic, scene, camera, begin };

  function tick(now) {
    requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - prev) / 1000);
    prev = now;
    if (crashCooldown > 0) crashCooldown -= dt;

    acc += dt;
    let steps = 0;
    while (acc >= FIXED_DT && steps < 4) {
      car.capturePrevState();
      car.stepControl(FIXED_DT, started ? input : { up: false, down: false, left: false, right: false, handbrake: false });
      physWorld.step(FIXED_DT);
      acc -= FIXED_DT;
      steps++;
    }
    if (acc >= FIXED_DT) acc = 0;
    const alpha = acc / FIXED_DT;

    car.syncVisuals(dt, camera, alpha);
    traffic.update(dt, car.root.position);
    world.update(dt);

    // Move shadow frustum with the car (snapped to shadow texels to prevent shadow shimmer)
    const p = car.root.position;
    const snap = (SD * 2) / 2048;
    const sx = Math.round(p.x / snap) * snap;
    const sz = Math.round(p.z / snap) * snap;
    sun.target.position.set(sx, p.y, sz);
    sun.position.set(sx + sunDir.x * 160, p.y + sunDir.y * 160, sz + sunDir.z * 160);

    if (started) {
      hud.update(car, traffic.vehicles);
      audio.update(car.state);
    }
    renderer.render(scene, camera);
  }
  requestAnimationFrame(tick);
}

init().catch((err) => {
  console.error(err);
  loadTxt.textContent = `加载出错：${err.message}`;
});
