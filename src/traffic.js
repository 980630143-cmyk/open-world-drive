// Realistic civilian AI traffic cruising the Ring Highway and City Avenues,
// with kinematic Cannon-es collision boxes and player-avoidance braking.
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { roads, CITY, GRID, sampleHeight } from './terrain.js';
import { mulberry32 } from './noise.js';

const PAINT_COLORS = [
  0xd8dce0, // silver
  0x24282e, // charcoal
  0xf0f1ef, // pearl white
  0x1d3557, // deep navy
  0x5b646c, // slate grey
  0x6b1d24, // burgundy
  0x264434, // forest green
  0x9a8f7e, // champagne
];

function buildTrafficCarMesh(color, isSuv) {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshPhysicalMaterial({
    color, metalness: 0.55, roughness: 0.28, clearcoat: 0.85, clearcoatRoughness: 0.12, envMapIntensity: 1.2,
  });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x111720, metalness: 0.2, roughness: 0.08, envMapIntensity: 1.5,
  });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0x1a1d21, roughness: 0.78 });
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x181a1d, roughness: 0.88 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xc8ccd2, metalness: 0.85, roughness: 0.25 });
  const headMat = new THREE.MeshStandardMaterial({ color: 0xfff8e6, emissive: 0xfff3d0, emissiveIntensity: 0.9, roughness: 0.2 });
  const tailMat = new THREE.MeshStandardMaterial({ color: 0xb01014, emissive: 0xff1a1a, emissiveIntensity: 0.8, roughness: 0.2 });

  const len = isSuv ? 4.55 : 4.45;
  const wid = isSuv ? 1.92 : 1.84;
  const bodyH = isSuv ? 0.68 : 0.56;
  const baseY = isSuv ? 0.36 : 0.30;

  // Lower body shell (car faces -Z)
  const lower = new THREE.Mesh(new THREE.BoxGeometry(wid, bodyH, len), bodyMat);
  lower.position.set(0, baseY + bodyH / 2, 0);
  lower.castShadow = true; lower.receiveShadow = true;
  g.add(lower);

  // Front & rear dark bumpers + grille
  const bumperF = new THREE.Mesh(new THREE.BoxGeometry(wid * 0.98, 0.24, 0.18), trimMat);
  bumperF.position.set(0, baseY + 0.14, -len / 2 - 0.02); g.add(bumperF);
  const bumperR = new THREE.Mesh(new THREE.BoxGeometry(wid * 0.98, 0.24, 0.18), trimMat);
  bumperR.position.set(0, baseY + 0.14, len / 2 + 0.02); g.add(bumperR);

  // Cabin greenhouse (tapered box)
  const cabLen = isSuv ? 2.55 : 2.15;
  const cabH = isSuv ? 0.64 : 0.52;
  const cabZ = isSuv ? 0.28 : 0.18;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(wid * 0.84, cabH, cabLen), bodyMat);
  cabin.position.set(0, baseY + bodyH + cabH / 2 - 0.04, cabZ);
  cabin.castShadow = true;
  g.add(cabin);

  // Windshield & rear/side tinted window band
  const windBand = new THREE.Mesh(new THREE.BoxGeometry(wid * 0.855, cabH * 0.72, cabLen * 0.88), glassMat);
  windBand.position.set(0, baseY + bodyH + cabH * 0.46, cabZ);
  g.add(windBand);
  const windFront = new THREE.Mesh(new THREE.BoxGeometry(wid * 0.81, cabH * 0.72, cabLen * 1.02), glassMat);
  windFront.position.set(0, baseY + bodyH + cabH * 0.46, cabZ);
  g.add(windFront);

  // Headlights (-Z) & Taillights (+Z)
  for (const sx of [-wid * 0.34, wid * 0.34]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.14, 0.08), headMat);
    hl.position.set(sx, baseY + bodyH * 0.66, -len / 2 - 0.02); g.add(hl);
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.14, 0.08), tailMat);
    tl.position.set(sx, baseY + bodyH * 0.68, len / 2 + 0.02); g.add(tl);
  }

  // 4 wheels
  const r = isSuv ? 0.36 : 0.33;
  const wGeo = new THREE.CylinderGeometry(r, r, 0.24, 14);
  wGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(r * 0.62, r * 0.62, 0.255, 10);
  rimGeo.rotateZ(Math.PI / 2);
  const wheels = [];
  for (const [wx, wz] of [[-wid * 0.48, -1.35], [wid * 0.48, -1.35], [-wid * 0.48, 1.35], [wid * 0.48, 1.35]]) {
    const wg = new THREE.Group();
    wg.position.set(wx, r, wz);
    wg.add(new THREE.Mesh(wGeo, wheelMat), new THREE.Mesh(rimGeo, rimMat));
    g.add(wg);
    wheels.push(wg);
  }
  return { group: g, wheels, r };
}

export function buildTraffic(scene, physWorld) {
  const rnd = mulberry32(8888);
  const vehicles = [];

  // 1. Highway ring traffic (both directions, right-hand lanes)
  const ring = roads.find(r => r.kind === 'highway');
  const ringPts = ring.pts;
  const ringLens = [0];
  for (let i = 0; i < ringPts.length; i++) {
    const a = ringPts[i], b = ringPts[(i + 1) % ringPts.length];
    ringLens.push(ringLens[i] + Math.hypot(b.x - a.x, b.z - a.z));
  }
  const ringTotal = ringLens[ringPts.length];

  function sampleRing(s, laneOff) {
    s = ((s % ringTotal) + ringTotal) % ringTotal;
    // binary search
    let lo = 0, hi = ringPts.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ringLens[m] <= s) lo = m; else hi = m - 1; }
    const next = (lo + 1) % ringPts.length;
    const segL = ringLens[lo + 1] - ringLens[lo] || 1;
    const t = (s - ringLens[lo]) / segL;
    const a = ringPts[lo], b = ringPts[next];
    const tx = (b.x - a.x) / segL, tz = (b.z - a.z) / segL;
    const rx = -tz, rz = tx;
    const x = a.x + (b.x - a.x) * t + rx * laneOff;
    const z = a.z + (b.z - a.z) * t + rz * laneOff;
    const y = ring.y[lo] + (ring.y[next] - ring.y[lo]) * t;
    return { x, y, z, tx, tz };
  }

  for (let i = 0; i < 24; i++) {
    const dir = i % 2 === 0 ? 1 : -1;
    const laneIdx = i % 4 < 2 ? 0 : 1;
    const laneOff = dir * (laneIdx === 0 ? 2.4 : 6.1);
    const baseSpeed = (laneIdx === 0 ? 26 : 21) + rnd() * 5; // m/s (~75-110 km/h)
    const { group, wheels, r } = buildTrafficCarMesh(PAINT_COLORS[Math.floor(rnd() * PAINT_COLORS.length)], rnd() < 0.38);
    scene.add(group);
    const body = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC });
    body.addShape(new CANNON.Box(new CANNON.Vec3(0.95, 0.72, 2.25)), new CANNON.Vec3(0, 0.76, 0));
    physWorld.addBody(body);
    vehicles.push({
      type: 'ring', s: (i / 24) * ringTotal + rnd() * 60, dir, laneOff,
      baseSpeed, speed: baseSpeed, group, wheels, r, body, x: 0, z: 0,
    });
  }

  // 2. City street cruisers looping around rectangular city avenues
  const cityLoops = [
    { c: -200, axis: 'z', dir: 1 }, { c: 0, axis: 'z', dir: -1 }, { c: 200, axis: 'z', dir: 1 },
    { c: -200, axis: 'x', dir: -1 }, { c: 0, axis: 'x', dir: 1 }, { c: 200, axis: 'x', dir: -1 },
    { c: -300, axis: 'z', dir: -1 }, { c: 300, axis: 'x', dir: 1 },
  ];
  for (let i = 0; i < 16; i++) {
    const loop = cityLoops[i % cityLoops.length];
    const baseSpeed = 11 + rnd() * 4.5; // ~40-56 km/h city speed
    const { group, wheels, r } = buildTrafficCarMesh(PAINT_COLORS[Math.floor(rnd() * PAINT_COLORS.length)], rnd() < 0.35);
    scene.add(group);
    const body = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC });
    body.addShape(new CANNON.Box(new CANNON.Vec3(0.95, 0.72, 2.25)), new CANNON.Vec3(0, 0.76, 0));
    physWorld.addBody(body);
    vehicles.push({
      type: 'city', loop, pos: -360 + ((i * 173) % 720),
      baseSpeed, speed: baseSpeed, group, wheels, r, body, x: 0, z: 0,
    });
  }

  return {
    vehicles,
    update(dt, playerPos) {
      for (const v of vehicles) {
        let x, y, z, fx, fz;
        if (v.type === 'ring') {
          const cur = sampleRing(v.s, v.laneOff);
          fx = cur.tx * v.dir; fz = cur.tz * v.dir;
          // Brake politely if player is directly ahead
          const dx = playerPos.x - cur.x, dz = playerPos.z - cur.z;
          const ahead = dx * fx + dz * fz;
          const side = Math.abs(-dx * fz + dz * fx);
          const wantSpeed = (ahead > 0 && ahead < 22 && side < 3.2) ? 0 : v.baseSpeed;
          v.speed += (wantSpeed - v.speed) * Math.min(1, dt * 4);
          v.s += v.dir * v.speed * dt;
          const nxt = sampleRing(v.s, v.laneOff);
          x = nxt.x; y = nxt.y + 0.04; z = nxt.z;
          fx = nxt.tx * v.dir; fz = nxt.tz * v.dir;
        } else {
          const { c, axis, dir } = v.loop;
          const laneOff = 3.4 * dir;
          if (axis === 'z') {
            x = c - laneOff; z = v.pos; fx = 0; fz = dir;
          } else {
            x = v.pos; z = c + laneOff; fx = dir; fz = 0;
          }
          const dx = playerPos.x - x, dz = playerPos.z - z;
          const ahead = dx * fx + dz * fz;
          const side = Math.abs(-dx * fz + dz * fx);
          const wantSpeed = (ahead > 0 && ahead < 18 && side < 3.2) ? 0 : v.baseSpeed;
          v.speed += (wantSpeed - v.speed) * Math.min(1, dt * 5);
          v.pos += dir * v.speed * dt;
          if (v.pos > CITY - 15) v.pos = -CITY + 15;
          if (v.pos < -CITY + 15) v.pos = CITY - 15;
          if (axis === 'z') z = v.pos; else x = v.pos;
          y = sampleHeight(x, z) + 0.02;
        }

        // Model faces -Z, so heading angle that maps (0,0,-1) -> (fx,0,fz) is atan2(-fx, -fz)
        const yaw = Math.atan2(-fx, -fz);
        v.x = x; v.z = z;
        v.group.position.set(x, y, z);
        v.group.rotation.set(0, yaw, 0);
        v.body.position.set(x, y, z);
        v.body.quaternion.setFromEuler(0, yaw, 0);

        const spin = (v.speed * dt) / v.r;
        for (const w of v.wheels) w.rotation.x -= spin;
      }
    },
  };
}
