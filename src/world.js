// Builds the open world: 2.4km terrain + physics heightfield, city downtown with
// skyscrapers/sidewalks/park/drift plaza, highway & mountain switchbacks,
// Mirror Lake, guardrails, highway signs, streetlights, and forests.
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import {
  HALF, ES, N, CITY, GRID, STREET_HW, LAKE,
  roads, heights, sampleHeight, slopeAt, roadQuery, smooth, lerp,
} from './terrain.js';
import { mulberry32, makeNoise2D, fbm } from './noise.js';
import { GeoBuilder } from './geom.js';
import { makeHighwaySign } from './textures.js';

export function buildWorld(scene, physWorld, assets) {
  const { tex, roadTex, facades, lobbyMat, foliage, aniso } = assets;
  const buildings = []; // { x0, z0, x1, z1, h } for minimap

  // ------------------------------------------------------------------ 1. Physics terrain & boundaries
  const groundMat = new CANNON.Material('ground');
  const matrix = Array.from({ length: N }, (_, xi) => {
    const col = new Float32Array(N);
    for (let yi = 0; yi < N; yi++) col[yi] = heights[(N - 1 - yi) * N + xi];
    return col;
  });
  const hfShape = new CANNON.Heightfield(matrix, { elementSize: ES });
  const hfBody = new CANNON.Body({ mass: 0, material: groundMat });
  hfBody.addShape(hfShape);
  hfBody.position.set(-HALF, 0, HALF);
  hfBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  physWorld.addBody(hfBody);

  // World edge invisible barriers
  const edge = HALF - 25;
  for (const [px, pz, sx, sz] of [
    [0, -edge, HALF, 4], [0, edge, HALF, 4], [-edge, 0, 4, HALF], [edge, 0, 4, HALF],
  ]) {
    const b = new CANNON.Body({ mass: 0 });
    b.addShape(new CANNON.Box(new CANNON.Vec3(sx, 200, sz)));
    b.position.set(px, 60, pz);
    physWorld.addBody(b);
  }

  function addStaticBox(x0, z0, x1, z1, y0, y1) {
    const hx = (x1 - x0) / 2, hy = (y1 - y0) / 2, hz = (z1 - z0) / 2;
    const b = new CANNON.Body({ mass: 0 });
    b.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)));
    b.position.set(x0 + hx, y0 + hy, z0 + hz);
    physWorld.addBody(b);
  }

  // ------------------------------------------------------------------ 2. Terrain visual mesh
  {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(N * N * 3);
    const uv = new Float32Array(N * N * 2);
    const blend = new Float32Array(N * N * 3);
    const macroN = makeNoise2D(404);

    for (let j = 0; j < N; j++) {
      const z = -HALF + j * ES;
      for (let i = 0; i < N; i++) {
        const x = -HALF + i * ES;
        const idx = j * N + i;
        const h = heights[idx];
        pos[idx * 3] = x;
        pos[idx * 3 + 1] = h;
        pos[idx * 3 + 2] = z;
        uv[idx * 2] = x / 14;
        uv[idx * 2 + 1] = z / 14;

        const sl = slopeAt(x, z);
        const rockSlope = smooth(0.32, 0.72, sl);
        const rockAlt = smooth(70, 155, h);
        const rockW = Math.min(1, Math.max(rockSlope, rockAlt * 0.85));
        const lakeDist = Math.hypot(x - LAKE.x, z - LAKE.z);
        const sandW = (1 - smooth(LAKE.level + 0.5, LAKE.level + 4.5, h)) * (1 - smooth(LAKE.r * 0.9, LAKE.r * 1.5, lakeDist));
        const macro = fbm(macroN, x / 220, z / 220, 3) * 0.5 + 0.5;
        blend[idx * 3] = rockW;
        blend[idx * 3 + 1] = sandW;
        blend[idx * 3 + 2] = macro;
      }
    }

    // Match CANNON.Heightfield cell diagonal split: (i+1, j) - (i, j-1) -> in (i,j) grid: (i, j+1)-(i+1, j)
    const indices = new Uint32Array((N - 1) * (N - 1) * 6);
    let ptr = 0;
    for (let j = 0; j < N - 1; j++) {
      for (let i = 0; i < N - 1; i++) {
        const a = j * N + i;
        const b = j * N + i + 1;
        const c = (j + 1) * N + i;
        const d = (j + 1) * N + i + 1;
        // Front face is CCW when viewed from +Y (normal pointing +Y)
        indices[ptr++] = a; indices[ptr++] = c; indices[ptr++] = b;
        indices[ptr++] = b; indices[ptr++] = c; indices[ptr++] = d;
      }
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('aBlend', new THREE.BufferAttribute(blend, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      map: tex.grass_diff,
      normalMap: tex.grass_nor,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: tex.grass_rough,
      roughness: 0.96,
      metalness: 0.0,
    });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uRockMap = { value: tex.rock_diff };
      shader.uniforms.uRockRough = { value: tex.rock_rough };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
          attribute vec3 aBlend;
          varying vec3 vBlend;
          varying vec3 vWPos;`)
        .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
          vBlend = aBlend;
          vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform sampler2D uRockMap;
          uniform sampler2D uRockRough;
          varying vec3 vBlend;
          varying vec3 vWPos;`)
        .replace('#include <map_fragment>', `
          vec2 uvNear = vWPos.xz / 14.0;
          vec2 uvFar  = vWPos.xz / 58.0 + vec2(0.37, 0.71);
          vec4 gA = texture2D(map, uvNear);
          vec4 gB = texture2D(map, uvFar);
          vec3 grassCol = mix(gA.rgb, gB.rgb, 0.38) * vec3(0.64, 0.78, 0.56);
          vec3 rockCol  = mix(texture2D(uRockMap, vWPos.xz / 16.0).rgb,
                              texture2D(uRockMap, vWPos.xz / 52.0).rgb, 0.42) * vec3(0.58, 0.61, 0.66);
          vec3 sandCol  = vec3(0.42, 0.39, 0.32);
          vec3 col = mix(grassCol, rockCol, vBlend.x);
          col = mix(col, sandCol, vBlend.y);
          // Subtle alpine snow dusting on high ridges
          float snowW = smoothstep(105.0, 165.0, vWPos.y) * (1.0 - smoothstep(0.55, 0.88, vBlend.x));
          col = mix(col, vec3(0.84, 0.86, 0.90), snowW * 0.55);
          col *= (0.80 + 0.34 * vBlend.z);
          diffuseColor.rgb *= col;
        `)
        .replace('#include <roughnessmap_fragment>', `
          float roughnessFactor = roughness;
          float rG = texture2D(roughnessMap, vWPos.xz / 14.0).g;
          float rR = texture2D(uRockRough, vWPos.xz / 16.0).g;
          roughnessFactor *= mix(rG, rR, vBlend.x);
        `);
    };

    const terrainMesh = new THREE.Mesh(geo, mat);
    terrainMesh.receiveShadow = true;
    scene.add(terrainMesh);
  }

  // ------------------------------------------------------------------ 3. City asphalt + lane markings
  {
    const asphDiff = tex.asphalt_diff.clone();
    asphDiff.repeat.set(CITY * 2 / 14, CITY * 2 / 14); asphDiff.needsUpdate = true;
    const asphNor = tex.asphalt_nor.clone();
    asphNor.repeat.set(CITY * 2 / 14, CITY * 2 / 14); asphNor.needsUpdate = true;
    const asphRough = tex.asphalt_rough.clone();
    asphRough.repeat.set(CITY * 2 / 14, CITY * 2 / 14); asphRough.needsUpdate = true;

    const cityRoadMat = new THREE.MeshStandardMaterial({
      map: asphDiff, normalMap: asphNor, normalScale: new THREE.Vector2(0.7, 0.7),
      roughnessMap: asphRough, roughness: 0.88, color: 0x9fa3a8,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    const cityAsphalt = new THREE.Mesh(new THREE.PlaneGeometry(CITY * 2, CITY * 2), cityRoadMat);
    cityAsphalt.rotation.x = -Math.PI / 2;
    cityAsphalt.position.y = 0.015;
    cityAsphalt.receiveShadow = true;
    scene.add(cityAsphalt);

    // Crisp city road markings (yellow double centerlines, white dashed, crosswalks, stop bars)
    const yellowB = new GeoBuilder(), whiteB = new GeoBuilder();
    const ym = 0.032;
    for (let c = -400; c <= 400; c += GRID) {
      for (let seg = -400; seg < 400; seg += GRID) {
        const a = seg + 11.5, b = seg + GRID - 11.5;
        // Double yellow centerlines along Z street (x = c) and X street (z = c)
        for (const off of [-0.14, 0.14]) {
          yellowB.rectUp(c + off - 0.06, a, c + off + 0.06, b, ym);
          yellowB.rectUp(a, c + off - 0.06, b, c + off + 0.06, ym);
        }
        // White curb-side edge lines
        for (const off of [-6.35, 6.35]) {
          whiteB.rectUp(c + off - 0.07, a, c + off + 0.07, b, ym);
          whiteB.rectUp(a, c + off - 0.07, b, c + off + 0.07, ym);
        }
        // Stop lines & zebra crosswalks at both ends of each block
        for (const end of [seg + 7.2, seg + GRID - 10.6]) {
          // Crosswalk stripes across Z street
          for (let s = -5.6; s <= 5.6; s += 1.4) {
            whiteB.rectUp(c + s - 0.32, end, c + s + 0.32, end + 3.4, ym);
            whiteB.rectUp(end, c + s - 0.32, end + 3.4, c + s + 0.32, ym);
          }
        }
        // Stop bars
        whiteB.rectUp(c + 0.4, seg + 11.2, c + 6.2, seg + 11.65, ym);
        whiteB.rectUp(c - 6.2, seg + GRID - 11.65, c - 0.4, seg + GRID - 11.2, ym);
        whiteB.rectUp(seg + 11.2, c - 6.2, seg + 11.65, c - 0.4, ym);
        whiteB.rectUp(seg + GRID - 11.65, c + 0.4, seg + GRID - 11.2, c + 6.2, ym);
      }
    }
    const yMat = new THREE.MeshStandardMaterial({ color: 0xe3ad24, roughness: 0.72, polygonOffset: true, polygonOffsetFactor: -2 });
    const wMat = new THREE.MeshStandardMaterial({ color: 0xe8eaec, roughness: 0.72, polygonOffset: true, polygonOffsetFactor: -2 });
    const yMesh = new THREE.Mesh(yellowB.build(), yMat); yMesh.receiveShadow = true; scene.add(yMesh);
    const wMesh = new THREE.Mesh(whiteB.build(), wMat); wMesh.receiveShadow = true; scene.add(wMesh);
  }

  // ------------------------------------------------------------------ 4. 3D Road ribbons outside city
  {
    const mkRoadMat = (diffTex) => new THREE.MeshStandardMaterial({
      map: diffTex,
      normalMap: tex.asphalt_nor,
      normalScale: new THREE.Vector2(0.75, 0.75),
      roughnessMap: tex.asphalt_rough,
      roughness: 0.86,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const mats = {
      highway: mkRoadMat(roadTex.highway),
      avenue: mkRoadMat(roadTex.avenue),
      mountain: mkRoadMat(roadTex.mountain),
    };
    const skirtMat = new THREE.MeshStandardMaterial({
      map: tex.rock_diff, roughness: 0.95, color: 0x6f6c66,
    });
    const skirtB = new GeoBuilder();

    for (const road of roads) {
      if (road.kind === 'city') continue;
      const pts = road.pts, n = pts.length, closed = road.closed;
      const hw = road.hw;
      const rb = new GeoBuilder();
      const segs = closed ? n : n - 1;
      const tangents = pts.map((_, i) => {
        const prev = pts[closed ? (i - 1 + n) % n : Math.max(0, i - 1)];
        const next = pts[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
        const dx = next.x - prev.x, dz = next.z - prev.z, L = Math.hypot(dx, dz) || 1;
        return { rx: -dz / L, rz: dx / L };
      });
      let dist = 0;
      const vScale = road.kind === 'highway' ? 20 : 14;
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % n;
        const a = pts[i], b = pts[j];
        const ta = tangents[i], tb = tangents[j];
        const ya = road.y[i] + 0.08, yb = road.y[j] + 0.08;
        const dSeg = Math.hypot(b.x - a.x, b.z - a.z);
        const v0 = dist / vScale, v1 = (dist + dSeg) / vScale;
        dist += dSeg;

        const aLx = a.x - ta.rx * hw, aLz = a.z - ta.rz * hw;
        const aRx = a.x + ta.rx * hw, aRz = a.z + ta.rz * hw;
        const bLx = b.x - tb.rx * hw, bLz = b.z - tb.rz * hw;
        const bRx = b.x + tb.rx * hw, bRz = b.z + tb.rz * hw;
        const aL = [aLx, Math.max(ya, sampleHeight(aLx, aLz) + 0.08), aLz];
        const aR = [aRx, Math.max(ya, sampleHeight(aRx, aRz) + 0.08), aRz];
        const bL = [bLx, Math.max(yb, sampleHeight(bLx, bLz) + 0.08), bLz];
        const bR = [bRx, Math.max(yb, sampleHeight(bRx, bRz) + 0.08), bRz];

        rb.quad(aL, aR, bR, bL, [0, 1, 0], [0, v0], [1, v0], [1, v1], [0, v1]);

        // Shoulder skirts dipping into terrain so edges never float on mountain slopes
        const sw = 1.8;
        const aLS = [a.x - ta.rx * (hw + sw), ya - 1.15, a.z - ta.rz * (hw + sw)];
        const bLS = [b.x - tb.rx * (hw + sw), yb - 1.15, b.z - tb.rz * (hw + sw)];
        const aRS = [a.x + ta.rx * (hw + sw), ya - 1.15, a.z + ta.rz * (hw + sw)];
        const bRS = [b.x + tb.rx * (hw + sw), yb - 1.15, b.z + tb.rz * (hw + sw)];
        skirtB.quad(aLS, aL, bL, bLS, [0, 0.8, 0], [0, v0], [0.2, v0], [0.2, v1], [0, v1]);
        skirtB.quad(aR, aRS, bRS, bR, [0, 0.8, 0], [0, v0], [0.2, v0], [0.2, v1], [0, v1]);
      }
      const mesh = new THREE.Mesh(rb.build(), mats[road.kind]);
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
    if (!skirtB.empty) {
      const sm = new THREE.Mesh(skirtB.build(), skirtMat);
      sm.receiveShadow = true;
      scene.add(sm);
    }
  }

  // ------------------------------------------------------------------ 5. City blocks: sidewalks, park, drift plaza & buildings
  const parkTrees = [];
  {
    const rnd = mulberry32(2026);
    const sidewalkB = new GeoBuilder();
    const curbB = new GeoBuilder();
    const roofB = new GeoBuilder();
    const lobbyB = new GeoBuilder();
    const hvacB = new GeoBuilder();
    const facadeBs = facades.map(() => new GeoBuilder());
    const curbH = 0.16;

    for (let bx = -400; bx < 400; bx += GRID) {
      for (let bz = -400; bz < 400; bz += GRID) {
        const x0 = bx + STREET_HW, x1 = bx + GRID - STREET_HW;
        const z0 = bz + STREET_HW, z1 = bz + GRID - STREET_HW;
        const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;

        // Raised concrete sidewalk slab + curb walls
        sidewalkB.rectUp(x0, z0, x1, z1, curbH, 5);
        curbB.wall(x0, z1, x1, z1, 0, curbH, 4, 1);
        curbB.wall(x1, z0, x0, z0, 0, curbH, 4, 1);
        curbB.wall(x1, z1, x1, z0, 0, curbH, 4, 1);
        curbB.wall(x0, z0, x0, z1, 0, curbH, 4, 1);

        // Central City Park (2 blocks at bx === -100, bz === -100 or 0)
        if (bx === -100 && (bz === -100 || bz === 0)) {
          buildCityParkBlock(scene, tex, x0, z0, x1, z1, curbH, bz === -100, parkTrees, rnd);
          continue;
        }

        // Open Drift & Parking Plaza (block bx === 100, bz === 0)
        if (bx === 100 && bz === 0) {
          buildDriftPlaza(scene, tex, x0, z0, x1, z1, curbH);
          continue;
        }

        // Street trees along outer sidewalk edges
        for (let k = 0; k < 3; k++) {
          const t = 0.2 + k * 0.3;
          if (rnd() < 0.65) parkTrees.push({ x: lerp(x0 + 3, x1 - 3, t), z: z0 + 2.4, s: 0.78 + rnd() * 0.25 });
          if (rnd() < 0.65) parkTrees.push({ x: lerp(x0 + 3, x1 - 3, t), z: z1 - 2.4, s: 0.78 + rnd() * 0.25 });
        }

        // Subdivide the inner buildable footprint [x0+5 .. x1-5] into 2x2 building parcels
        const px0 = x0 + 5.5, px1 = x1 - 5.5, pz0 = z0 + 5.5, pz1 = z1 - 5.5;
        const mx = (px0 + px1) / 2, mz = (pz0 + pz1) / 2;
        const distFromCenter = Math.hypot(cx, cz);

        // Downtown core has larger single/dual towers; outer city has 4 varied buildings per block
        const parcels = distFromCenter < 180 && rnd() < 0.45
          ? [[px0, pz0, mx - 2.5, pz1], [mx + 2.5, pz0, px1, pz1]]
          : [
              [px0, pz0, mx - 2.5, mz - 2.5],
              [mx + 2.5, pz0, px1, mz - 2.5],
              [px0, mz + 2.5, mx - 2.5, pz1],
              [mx + 2.5, mz + 2.5, px1, pz1],
            ];

        for (const [ax, az, bx2, bz2] of parcels) {
          const inset = 1.0 + rnd() * 2.2;
          const fx0 = ax + inset, fz0 = az + inset, fx1 = bx2 - inset, fz1 = bz2 - inset;
          if (fx1 - fx0 < 12 || fz1 - fz0 < 12) continue;

          // Height tapers realistically from downtown CBD outward
          const coreFactor = Math.max(0, 1 - distFromCenter / 460);
          let h = 11 + coreFactor * coreFactor * 78 + rnd() * (14 + coreFactor * 36);
          h = Math.round(h / 3.6) * 3.6; // snap to floor height

          const style = coreFactor > 0.55
            ? (rnd() < 0.72 ? Math.floor(rnd() * 2) : 2 + Math.floor(rnd() * 2))
            : (rnd() < 0.35 ? 4 : 2 + Math.floor(rnd() * 2));
          const fb = facadeBs[style];
          const tileW = style < 2 ? 16 : 14;
          const tileH = 14.4; // 4 floors per texture repeat

          // Ground floor lobby/podium
          const lobbyH = Math.min(4.8, h * 0.35);
          lobbyB.box(fx0, fz0, fx1, fz1, curbH, curbH + lobbyH, 12, 6, null);

          // Main tower body
          const hasSetback = h > 36 && rnd() < 0.65;
          const midH = hasSetback ? curbH + Math.round((h * 0.68) / 3.6) * 3.6 : curbH + h;
          fb.box(fx0, fz0, fx1, fz1, curbH + lobbyH, midH, tileW, tileH, roofB);

          if (hasSetback) {
            const sb = 2.6 + rnd() * 2.4;
            if (fx1 - fx0 - sb * 2 > 8 && fz1 - fz0 - sb * 2 > 8) {
              fb.box(fx0 + sb, fz0 + sb, fx1 - sb, fz1 - sb, midH, curbH + h, tileW, tileH, roofB);
              // Rooftop mechanical penthouse
              hvacB.box(fx0 + sb + 2, fz0 + sb + 2, fx0 + sb + 8, fz0 + sb + 7, curbH + h, curbH + h + 3.2, 6, 4, roofB);
            }
          } else {
            // Rooftop HVAC unit
            const cxr = (fx0 + fx1) / 2, czr = (fz0 + fz1) / 2;
            hvacB.box(cxr - 3, czr - 2.5, cxr + 3, czr + 2.5, midH, midH + 2.2, 6, 4, roofB);
          }

          addStaticBox(fx0, fz0, fx1, fz1, 0, curbH + h);
          buildings.push({ x0: fx0, z0: fz0, x1: fx1, z1: fz1, h });
        }
      }
    }

    const swMat = new THREE.MeshStandardMaterial({
      map: tex.sidewalk_diff, normalMap: tex.sidewalk_nor, normalScale: new THREE.Vector2(0.6, 0.6),
      roughnessMap: tex.sidewalk_rough, roughness: 0.92,
    });
    const swMesh = new THREE.Mesh(sidewalkB.build(), swMat); swMesh.receiveShadow = true; scene.add(swMesh);
    const curbMesh = new THREE.Mesh(curbB.build(), new THREE.MeshStandardMaterial({ color: 0xa2a09a, roughness: 0.9 }));
    curbMesh.receiveShadow = true; scene.add(curbMesh);

    const roofMesh = new THREE.Mesh(roofB.build(), new THREE.MeshStandardMaterial({
      map: tex.sidewalk_diff, roughness: 0.95, color: 0x76787c,
    }));
    roofMesh.receiveShadow = true; scene.add(roofMesh);

    const lobbyMesh = new THREE.Mesh(lobbyB.build(), lobbyMat);
    lobbyMesh.castShadow = true; lobbyMesh.receiveShadow = true; scene.add(lobbyMesh);

    const hvacMesh = new THREE.Mesh(hvacB.build(), new THREE.MeshStandardMaterial({
      color: 0x8d9298, roughness: 0.65, metalness: 0.4,
    }));
    hvacMesh.castShadow = true; hvacMesh.receiveShadow = true; scene.add(hvacMesh);

    facadeBs.forEach((fb, idx) => {
      if (fb.empty) return;
      const m = new THREE.Mesh(fb.build(), facades[idx]);
      m.castShadow = true; m.receiveShadow = true;
      scene.add(m);
    });
  }

  // ------------------------------------------------------------------ 6. Streetlights & Highway Gantries & Guardrails
  buildStreetLights(scene);
  buildGuardrails(scene, physWorld);
  buildHighwaySigns(scene, aniso);

  // ------------------------------------------------------------------ 7. Mirror Lake + Pier
  const waterMesh = buildLake(scene, foliage.waterNor, tex.sidewalk_diff);

  // ------------------------------------------------------------------ 8. Forests, City Trees & Boulders
  buildTreesAndRocks(scene, foliage, tex, parkTrees);

  return {
    groundMat,
    buildings,
    update(dt) {
      foliage.waterNor.offset.x = (foliage.waterNor.offset.x + dt * 0.018) % 1;
      foliage.waterNor.offset.y = (foliage.waterNor.offset.y + dt * 0.011) % 1;
      waterMesh.position.y = LAKE.level + Math.sin(performance.now() * 0.0012) * 0.03;
    },
  };
}

// ==================================================================== helpers

function buildCityParkBlock(scene, tex, x0, z0, x1, z1, curbH, hasFountain, parkTrees, rnd) {
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const w = x1 - x0 - 6, d = z1 - z0 - 6;
  const lawnDiff = tex.grass_diff.clone(); lawnDiff.repeat.set(7, 7); lawnDiff.needsUpdate = true;
  const lawn = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshStandardMaterial({
    map: lawnDiff, roughness: 0.95, color: 0xa2b895,
  }));
  lawn.rotation.x = -Math.PI / 2;
  lawn.position.set(cx, curbH + 0.03, cz);
  lawn.receiveShadow = true;
  scene.add(lawn);

  // Criss-cross park paths
  const pathMat = new THREE.MeshStandardMaterial({ map: tex.sidewalk_diff, roughness: 0.9, color: 0xd0cbc0 });
  for (const [pw, pd] of [[w, 4.5], [4.5, d]]) {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(pw, pd), pathMat);
    p.rotation.x = -Math.PI / 2;
    p.position.set(cx, curbH + 0.05, cz);
    p.receiveShadow = true;
    scene.add(p);
  }

  if (hasFountain) {
    const plaza = new THREE.Mesh(new THREE.CylinderGeometry(14, 14.3, 0.14, 32), pathMat);
    plaza.position.set(cx, curbH + 0.08, cz); plaza.receiveShadow = true; scene.add(plaza);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(6, 0.45, 10, 32),
      new THREE.MeshStandardMaterial({ color: 0xc2beb6, roughness: 0.75 }));
    rim.rotation.x = Math.PI / 2; rim.position.set(cx, curbH + 0.65, cz); scene.add(rim);
    const pool = new THREE.Mesh(new THREE.CylinderGeometry(5.8, 5.8, 0.5, 28),
      new THREE.MeshStandardMaterial({ color: 0x26748b, roughness: 0.1, metalness: 0.25 }));
    pool.position.set(cx, curbH + 0.36, cz); scene.add(pool);
  }

  for (let i = 0; i < 24; i++) {
    const tx = x0 + 7 + rnd() * (x1 - x0 - 14);
    const tz = z0 + 7 + rnd() * (z1 - z0 - 14);
    if (Math.abs(tx - cx) < 6 || Math.abs(tz - cz) < 6) continue;
    if (hasFountain && Math.hypot(tx - cx, tz - cz) < 16) continue;
    parkTrees.push({ x: tx, z: tz, s: 0.85 + rnd() * 0.45 });
  }
}

function buildDriftPlaza(scene, tex, x0, z0, x1, z1, curbH) {
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const w = x1 - x0 - 2, d = z1 - z0 - 2;
  const asph = tex.asphalt_diff.clone(); asph.repeat.set(6, 6); asph.needsUpdate = true;
  const pad = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshStandardMaterial({
    map: asph, roughness: 0.88, color: 0x90949a,
  }));
  pad.rotation.x = -Math.PI / 2;
  pad.position.set(cx, curbH + 0.025, cz);
  pad.receiveShadow = true;
  scene.add(pad);

  // Painted drift circle & parking bay lines
  const ring = new THREE.Mesh(new THREE.RingGeometry(15.5, 16.0, 48),
    new THREE.MeshStandardMaterial({ color: 0xe6e8ea, roughness: 0.7 }));
  ring.rotation.x = -Math.PI / 2; ring.position.set(cx, curbH + 0.04, cz); scene.add(ring);

  const lines = new GeoBuilder();
  for (let x = x0 + 8; x <= x1 - 8; x += 4.2) {
    lines.rectUp(x - 0.07, z0 + 4, x + 0.07, z0 + 11, curbH + 0.04);
    lines.rectUp(x - 0.07, z1 - 11, x + 0.07, z1 - 4, curbH + 0.04);
  }
  scene.add(new THREE.Mesh(lines.build(), new THREE.MeshStandardMaterial({ color: 0xdce0e2, roughness: 0.75 })));
}

function buildStreetLights(scene) {
  const placements = [];
  for (let c = -400; c <= 400; c += GRID) {
    for (let s = -360; s <= 360; s += 50) {
      if (Math.abs(((s + 400) % GRID) - 0) < 12) continue;
      placements.push([c + 8.2, s, 0]);
      placements.push([s, c - 8.2, Math.PI / 2]);
    }
  }
  const poleGeo = new THREE.CylinderGeometry(0.11, 0.16, 8.2, 8);
  poleGeo.translate(0, 4.1, 0);
  const armGeo = new THREE.BoxGeometry(2.1, 0.12, 0.14);
  armGeo.translate(-1.0, 8.05, 0);
  const lampGeo = new THREE.BoxGeometry(0.75, 0.16, 0.32);
  lampGeo.translate(-1.95, 7.95, 0);

  const metalMat = new THREE.MeshStandardMaterial({ color: 0x5c636b, roughness: 0.45, metalness: 0.75 });
  const bulbMat = new THREE.MeshStandardMaterial({ color: 0xfff3dc, emissive: 0xffe4b5, emissiveIntensity: 0.6, roughness: 0.3 });

  const poles = new THREE.InstancedMesh(poleGeo, metalMat, placements.length);
  const arms = new THREE.InstancedMesh(armGeo, metalMat, placements.length);
  const lamps = new THREE.InstancedMesh(lampGeo, bulbMat, placements.length);
  const dummy = new THREE.Object3D();
  placements.forEach(([x, z, rot], i) => {
    dummy.position.set(x, 0.16, z);
    dummy.rotation.set(0, rot, 0);
    dummy.updateMatrix();
    poles.setMatrixAt(i, dummy.matrix);
    arms.setMatrixAt(i, dummy.matrix);
    lamps.setMatrixAt(i, dummy.matrix);
  });
  poles.castShadow = true;
  scene.add(poles, arms, lamps);
}

function buildGuardrails(scene, physWorld) {
  const railB = new GeoBuilder();
  const postMat = new THREE.MeshStandardMaterial({ color: 0x7b828a, roughness: 0.55, metalness: 0.65 });
  const posts = [];

  for (const road of roads) {
    if (road.kind !== 'mountain' && road.kind !== 'highway') continue;
    const pts = road.pts, n = pts.length, closed = road.closed;
    const segs = closed ? n : n - 1;
    const hw = road.hw + 0.45;

    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % n;
      const a = pts[i], b = pts[j];
      const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1;
      const rx = -dz / L, rz = dx / L;
      const ya = road.y[i], yb = road.y[j];

      for (const side of [-1, 1]) {
        const ax = a.x + rx * hw * side, az = a.z + rz * hw * side;
        const bx = b.x + rx * hw * side, bz = b.z + rz * hw * side;
        const slopeOut = sampleHeight((ax + bx) / 2 + rx * 4 * side, (az + bz) / 2 + rz * 4 * side) - (ya + yb) / 2;
        // Put guardrails along steep drop-offs (mountain road cliffs + elevated highway embankments)
        if (road.kind === 'mountain' ? slopeOut < -0.55 : slopeOut < -1.8) {
          railB.quad([ax, ya + 0.45, az], [bx, yb + 0.45, bz], [bx, yb + 0.80, bz], [ax, ya + 0.80, az], [-rx * side, 0, -rz * side]);
          railB.quad([bx, yb + 0.45, bz], [ax, ya + 0.45, az], [ax, ya + 0.80, az], [bx, yb + 0.80, bz], [rx * side, 0, rz * side]);
          if (i % 2 === 0) posts.push([ax, ya, az]);
          // Every 2nd segment add a slender physics rail on steep mountain cliffs
          if (road.kind === 'mountain' && i % 2 === 0) {
            const body = new CANNON.Body({ mass: 0 });
            body.addShape(new CANNON.Box(new CANNON.Vec3(0.2, 0.7, L)));
            body.position.set((ax + bx) / 2, (ya + yb) / 2 + 0.55, (az + bz) / 2);
            body.quaternion.setFromEuler(0, Math.atan2(dx, dz), 0);
            physWorld.addBody(body);
          }
        }
      }
    }
  }
  if (!railB.empty) {
    const rm = new THREE.Mesh(railB.build(), new THREE.MeshStandardMaterial({
      color: 0xa7aeb6, roughness: 0.42, metalness: 0.78,
    }));
    rm.castShadow = true; rm.receiveShadow = true;
    scene.add(rm);
  }
  if (posts.length > 0) {
    const pGeo = new THREE.BoxGeometry(0.12, 0.88, 0.12);
    pGeo.translate(0, 0.44, 0);
    const im = new THREE.InstancedMesh(pGeo, postMat, posts.length);
    const dummy = new THREE.Object3D();
    posts.forEach(([x, y, z], i) => { dummy.position.set(x, y, z); dummy.updateMatrix(); im.setMatrixAt(i, dummy.matrix); });
    scene.add(im);
  }
}

function buildHighwaySigns(scene, aniso) {
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x7a8088, roughness: 0.45, metalness: 0.8 });
  const specs = [
    { x: 0, z: -435, yaw: 0, cn: '环城高速  北', en: 'RING HIGHWAY NORTH', arr: '↑   ↑' },
    { x: 0, z: 435, yaw: Math.PI, cn: '环城高速  南', en: 'RING HIGHWAY SOUTH', arr: '↑   ↑' },
    { x: 435, z: 0, yaw: -Math.PI / 2, cn: '环城高速  东 · 盘山公路', en: 'RING HWY EAST / MOUNTAIN PASS', arr: '↑   ↗' },
    { x: -435, z: 0, yaw: Math.PI / 2, cn: '环城高速  西 · 镜湖景区', en: 'RING HWY WEST / MIRROR LAKE', arr: '↖   ↑' },
  ];
  for (const s of specs) {
    const y = sampleHeight(s.x, s.z);
    const g = new THREE.Group();
    g.position.set(s.x, y, s.z);
    g.rotation.y = s.yaw;
    const span = 16.5;
    for (const sx of [-span / 2, span / 2]) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 7.6, 10), steelMat);
      col.position.set(sx, 3.8, 0); col.castShadow = true; g.add(col);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(span + 0.6, 0.35, 0.35), steelMat);
    beam.position.set(0, 7.3, 0); g.add(beam);
    const signTex = makeHighwaySign(s.cn, s.en, s.arr, aniso);
    const board = new THREE.Mesh(new THREE.BoxGeometry(7.2, 2.5, 0.14), [
      steelMat, steelMat, steelMat, steelMat,
      new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.35, metalness: 0.1 }),
      new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.35, metalness: 0.1 }),
    ]);
    board.position.set(0, 6.8, 0.15); board.castShadow = true; g.add(board);
    scene.add(g);
  }
}

function buildLake(scene, waterNor, woodTex) {
  const waterGeo = new THREE.CircleGeometry(LAKE.r * 1.38, 64);
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x164154,
    normalMap: waterNor,
    normalScale: new THREE.Vector2(0.42, 0.42),
    roughness: 0.08,
    metalness: 0.25,
    envMapIntensity: 1.5,
    transparent: true,
    opacity: 0.88,
  });
  const water = new THREE.Mesh(waterGeo, waterMat);
  water.rotation.x = -Math.PI / 2;
  water.position.set(LAKE.x, LAKE.level, LAKE.z);
  water.receiveShadow = true;
  scene.add(water);

  // Wooden lakeside viewing pier near the lakeside road end (-690, 720)
  const px = -705, pz = 715;
  const pierGroup = new THREE.Group();
  pierGroup.position.set(px - 8, LAKE.level, pz);
  pierGroup.rotation.y = 0.15;
  const pierMat = new THREE.MeshStandardMaterial({ map: woodTex, color: 0x8e6b4a, roughness: 0.88 });
  const pilingMat = new THREE.MeshStandardMaterial({ color: 0x4c3a2b, roughness: 0.95 });
  const deck = new THREE.Mesh(new THREE.BoxGeometry(24, 0.35, 5.2), pierMat);
  deck.position.set(0, 0.95, 0);
  deck.castShadow = true; deck.receiveShadow = true;
  pierGroup.add(deck);
  const pileGeo = new THREE.CylinderGeometry(0.18, 0.2, 4.0, 8);
  for (const lx of [-10, -4, 2, 8]) {
    for (const lz of [-2.1, 2.1]) {
      const p = new THREE.Mesh(pileGeo, pilingMat);
      p.position.set(lx, -0.9, lz);
      pierGroup.add(p);
    }
  }
  scene.add(pierGroup);

  return water;
}

function makeCrossedFoliageGeo(w, h, yOff) {
  // 3 intersecting planes emitted as paired FrontSide quads with upward-biased normals
  // so WebGL never flips a backface normal downward into pitch-black shadow.
  const b = new GeoBuilder();
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI;
    const cx = Math.cos(a) * w * 0.5, cz = Math.sin(a) * w * 0.5;
    const nx = -Math.sin(a) * 0.30, nz = Math.cos(a) * 0.30;
    const nF = [nx, 0.92, nz];
    const nB = [-nx, 0.92, -nz];
    b.quad([-cx, yOff, -cz], [cx, yOff, cz], [cx, yOff + h, cz], [-cx, yOff + h, -cz], nF);
    b.quad([cx, yOff, cz], [-cx, yOff, -cz], [-cx, yOff + h, -cz], [cx, yOff + h, cz], nB);
  }
  return b.build();
}

function buildTreesAndRocks(scene, foliage, tex, parkTrees) {
  const rnd = mulberry32(7777);

  // Pine trees on hills & mountains outside the city
  const pines = [];
  for (let i = 0; i < 4200 && pines.length < 1850; i++) {
    const x = (rnd() * 2 - 1) * (HALF - 40);
    const z = (rnd() * 2 - 1) * (HALF - 40);
    if (Math.abs(x) < CITY + 28 && Math.abs(z) < CITY + 28) continue;
    const h = sampleHeight(x, z);
    if (h < LAKE.level + 2.5 || h > 160) continue;
    if (slopeAt(x, z) > 0.62) continue;
    const q = roadQuery(x, z);
    if (q && q.edge < 6.5) continue;
    pines.push({ x, y: h - 0.3, z, s: 0.72 + rnd() * 0.75, rot: rnd() * Math.PI * 2 });
  }

  const barkMat = new THREE.MeshStandardMaterial({ map: foliage.bark, roughness: 0.95 });
  const pineLeafMat = new THREE.MeshStandardMaterial({
    map: foliage.pine, alphaTest: 0.38, side: THREE.FrontSide, roughness: 0.92,
  });
  const pineTrunkGeo = new THREE.CylinderGeometry(0.12, 0.34, 4.5, 6);
  pineTrunkGeo.translate(0, 2.25, 0);
  const pineCanopyGeo = makeCrossedFoliageGeo(6.4, 12.0, 1.5);

  const pineTrunks = new THREE.InstancedMesh(pineTrunkGeo, barkMat, pines.length);
  const pineCanopies = new THREE.InstancedMesh(pineCanopyGeo, pineLeafMat, pines.length);
  const dummy = new THREE.Object3D();
  const cTmp = new THREE.Color();
  pines.forEach((t, i) => {
    dummy.position.set(t.x, t.y, t.z);
    dummy.rotation.set(0, t.rot, 0);
    dummy.scale.setScalar(t.s);
    dummy.updateMatrix();
    pineTrunks.setMatrixAt(i, dummy.matrix);
    pineCanopies.setMatrixAt(i, dummy.matrix);
    const tint = 0.82 + rnd() * 0.34;
    cTmp.setRGB(tint * 0.95, tint, tint * 0.92);
    pineCanopies.setColorAt(i, cTmp);
  });
  pineCanopies.castShadow = false;
  scene.add(pineTrunks, pineCanopies);

  // Urban & park broadleaf trees
  const leafMat = new THREE.MeshStandardMaterial({
    map: foliage.leaf, alphaTest: 0.40, side: THREE.FrontSide, roughness: 0.90,
  });
  const cityTrunkGeo = new THREE.CylinderGeometry(0.14, 0.24, 3.6, 6);
  cityTrunkGeo.translate(0, 1.8, 0);
  const cityCanopyGeo = makeCrossedFoliageGeo(6.2, 6.2, 2.4);

  const cTrunks = new THREE.InstancedMesh(cityTrunkGeo, barkMat, parkTrees.length);
  const cCanopies = new THREE.InstancedMesh(cityCanopyGeo, leafMat, parkTrees.length);
  parkTrees.forEach((t, i) => {
    dummy.position.set(t.x, 0.16, t.z);
    dummy.rotation.set(0, rnd() * Math.PI * 2, 0);
    dummy.scale.setScalar(t.s);
    dummy.updateMatrix();
    cTrunks.setMatrixAt(i, dummy.matrix);
    cCanopies.setMatrixAt(i, dummy.matrix);
    const tint = 0.85 + rnd() * 0.3;
    cTmp.setRGB(tint, tint * 1.02, tint * 0.9);
    cCanopies.setColorAt(i, cTmp);
  });
  cCanopies.castShadow = true;
  scene.add(cTrunks, cCanopies);

  // Natural boulders along lake shore and mountain slopes
  const boulders = [];
  for (let i = 0; i < 600 && boulders.length < 150; i++) {
    const nearLake = i < 180;
    const x = nearLake ? LAKE.x + (rnd() * 2 - 1) * (LAKE.r * 1.45) : (rnd() * 2 - 1) * (HALF - 60);
    const z = nearLake ? LAKE.z + (rnd() * 2 - 1) * (LAKE.r * 1.45) : (rnd() * 2 - 1) * (HALF - 60);
    if (Math.abs(x) < CITY + 40 && Math.abs(z) < CITY + 40) continue;
    const h = sampleHeight(x, z);
    if (nearLake && (h < LAKE.level - 0.5 || h > LAKE.level + 6)) continue;
    if (!nearLake && h < 35) continue;
    const q = roadQuery(x, z);
    if (q && q.edge < 8) continue;
    boulders.push({ x, y: h - 0.4, z, sx: 1.4 + rnd() * 3.2, sy: 0.9 + rnd() * 2.2, sz: 1.4 + rnd() * 3.2, rot: rnd() * 6 });
  }
  const rockGeo = new THREE.DodecahedronGeometry(1, 1);
  // Slightly roughen boulder vertices so they don't look geometric
  const rp = rockGeo.attributes.position;
  for (let i = 0; i < rp.count; i++) {
    const vx = rp.getX(i), vy = rp.getY(i), vz = rp.getZ(i);
    const f = 0.82 + 0.34 * Math.sin(vx * 4.3 + vy * 3.1 + vz * 2.7);
    rp.setXYZ(i, vx * f, vy * f, vz * f);
  }
  rockGeo.computeVertexNormals();
  const rockMat = new THREE.MeshStandardMaterial({
    map: tex.rock_diff, normalMap: tex.rock_nor, roughnessMap: tex.rock_rough, roughness: 0.95,
  });
  const rockIM = new THREE.InstancedMesh(rockGeo, rockMat, boulders.length);
  boulders.forEach((b, i) => {
    dummy.position.set(b.x, b.y, b.z);
    dummy.rotation.set(b.rot * 0.3, b.rot, b.rot * 0.2);
    dummy.scale.set(b.sx, b.sy, b.sz);
    dummy.updateMatrix();
    rockIM.setMatrixAt(i, dummy.matrix);
  });
  rockIM.castShadow = true; rockIM.receiveShadow = true;
  scene.add(rockIM);
}
