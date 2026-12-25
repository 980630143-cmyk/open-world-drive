// HUD updater: digital speedometer, gear & RPM bar, toast messages,
// and a crisp GPS-style circular minimap baked once from world data.
import { HALF, CITY, LAKE, roads, heights, N, ES } from './terrain.js';

export function createHUD(buildings) {
  const hudEl = document.getElementById('hud');
  const spdEl = document.getElementById('spd');
  const gearEl = document.getElementById('gear');
  const rpmEl = document.getElementById('rpm');
  const mapCanvas = document.getElementById('minimap');
  const mctx = mapCanvas.getContext('2d');
  const toastEl = document.getElementById('toast');
  const helpEl = document.getElementById('help');
  const zoneEl = document.getElementById('zone');

  // Pre-bake static 1024x1024 map of the entire 2.4km world (terrain + lake + city + all roads)
  const MS = 1024;
  const mapBg = document.createElement('canvas');
  mapBg.width = MS; mapBg.height = MS;
  const g = mapBg.getContext('2d');
  const toMap = v => ((v + HALF) / (2 * HALF)) * MS;

  // Terrain elevation shading
  const img = g.createImageData(MS, MS);
  for (let py = 0; py < MS; py++) {
    const wz = -HALF + (py / MS) * 2 * HALF;
    const j = Math.min(N - 1, Math.max(0, Math.round((wz + HALF) / ES)));
    for (let px = 0; px < MS; px++) {
      const wx = -HALF + (px / MS) * 2 * HALF;
      const i = Math.min(N - 1, Math.max(0, Math.round((wx + HALF) / ES)));
      const h = heights[j * N + i];
      let R, G, B;
      if (Math.hypot(wx - LAKE.x, wz - LAKE.z) < LAKE.r * 1.38 && h <= LAKE.level + 0.2) {
        R = 32; G = 88; B = 122;
      } else if (Math.abs(wx) <= CITY && Math.abs(wz) <= CITY) {
        R = 46; G = 51; B = 58;
      } else {
        const k = Math.min(1, Math.max(0, h / 140));
        R = Math.round(42 + k * 54);
        G = Math.round(64 + k * 42);
        B = Math.round(46 + k * 48);
      }
      const idx = (py * MS + px) * 4;
      img.data[idx] = R; img.data[idx + 1] = G; img.data[idx + 2] = B; img.data[idx + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);

  // Buildings footprint
  g.fillStyle = 'rgba(130, 142, 158, 0.55)';
  for (const b of buildings) {
    const x = toMap(b.x0), z = toMap(b.z0);
    g.fillRect(x, z, toMap(b.x1) - x, toMap(b.z1) - z);
  }

  // Park highlight
  g.fillStyle = 'rgba(72, 128, 78, 0.72)';
  g.fillRect(toMap(-93), toMap(-93), toMap(-7) - toMap(-93), toMap(93) - toMap(-93));

  // Roads
  for (const r of roads) {
    g.beginPath();
    r.pts.forEach((p, idx) => {
      const mx = toMap(p.x), mz = toMap(p.z);
      if (idx === 0) g.moveTo(mx, mz); else g.lineTo(mx, mz);
    });
    if (r.closed) g.closePath();
    g.lineCap = 'round'; g.lineJoin = 'round';
    g.strokeStyle = r.kind === 'highway' ? '#f3c14b' : r.kind === 'mountain' ? '#c8a878' : '#d2d8e0';
    g.lineWidth = r.kind === 'highway' ? 4.5 : r.kind === 'avenue' ? 3.2 : 2.2;
    g.stroke();
  }

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.style.opacity = '0'; }, 1900);
  }

  function show() { hudEl.classList.remove('hidden'); }
  function toggleHelp() { helpEl.classList.toggle('hidden'); }

  function update(car, trafficVehicles) {
    const st = car.state;
    spdEl.textContent = Math.round(Math.abs(st.speedKmh));
    gearEl.textContent = st.gear === -1 ? 'R' : st.gear === 0 ? 'N' : String(st.gear);
    rpmEl.style.width = `${Math.round(st.rpm * 100)}%`;

    // Minimap centered on player (world north-up, zoom ~450m radius)
    const W = mapCanvas.width, H = mapCanvas.height;
    const zoom = 2.6;
    const px = car.root.position.x, pz = car.root.position.z;
    if (zoneEl) {
      let zone = '郊外山林 · Highlands';
      if (Math.hypot(px - LAKE.x, pz - LAKE.z) < 260) zone = '镜湖景区 · Mirror Lake';
      else if (px > 620 && pz < -580) zone = '盘山公路 · Mountain Pass';
      else if (px >= -100 && px <= 0 && pz >= -100 && pz <= 100) zone = '中央公园 · Central Park';
      else if (px >= 100 && px <= 200 && pz >= 0 && pz <= 100) zone = '漂移广场 · Drift Plaza';
      else if (Math.abs(px) <= CITY && Math.abs(pz) <= CITY) zone = '市中心 · Downtown';
      else if (Math.abs(Math.hypot(px, pz) - 730) < 95) zone = '环城高速 · Ring Highway';
      if (zoneEl.textContent !== zone) zoneEl.textContent = zone;
    }
    const mx = toMap(px), mz = toMap(pz);

    mctx.clearRect(0, 0, W, H);
    mctx.save();
    mctx.translate(W / 2, H / 2);
    mctx.scale(zoom, zoom);
    mctx.drawImage(mapBg, -mx, -mz);

    // Live traffic dots
    mctx.fillStyle = 'rgba(255,255,255,0.78)';
    for (const v of trafficVehicles) {
      const vx = toMap(v.x) - mx, vz = toMap(v.z) - mz;
      if (vx * vx + vz * vz > 220 * 220) continue;
      mctx.beginPath();
      mctx.arc(vx, vz, 1.9, 0, Math.PI * 2);
      mctx.fill();
    }
    mctx.restore();

    // Player heading triangle at center
    // Forward vector of carRoot is (0, 0, -1) transformed by carRoot.quaternion
    const q = car.root.quaternion;
    const fx = -2 * (q.x * q.z + q.w * q.y);
    const fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
    const ang = Math.atan2(fx, -fz);

    mctx.save();
    mctx.translate(W / 2, H / 2);
    mctx.rotate(ang);
    mctx.fillStyle = '#ff3b30';
    mctx.strokeStyle = '#ffffff';
    mctx.lineWidth = 3;
    mctx.beginPath();
    mctx.moveTo(0, -14);
    mctx.lineTo(10, 11);
    mctx.lineTo(0, 6);
    mctx.lineTo(-10, 11);
    mctx.closePath();
    mctx.fill();
    mctx.stroke();
    mctx.restore();
  }

  return { show, showToast, toggleHelp, update };
}
