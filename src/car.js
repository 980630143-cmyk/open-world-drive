// Realistic RaycastVehicle sports car (Ferrari glTF + Cannon-es physics +
// 6-speed auto transmission + handbrake drift + skid marks + multi-mode camera).
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { sampleHeight, roadQuery, nearestRoadPose, CITY } from './terrain.js';

const GEAR_RATIOS = [3.6, 2.35, 1.68, 1.26, 0.96, 0.76]; // 1..6
const GEAR_MAX_KMH = [62, 102, 145, 190, 232, 275];

export async function createPlayerCar(scene, physWorld, assets, onProgress) {
  // ------------------------------------------------------------------ 1. Load Ferrari glTF
  const draco = new DRACOLoader();
  draco.setDecoderPath('./draco/');
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);
  onProgress?.(0.92, '加载法拉利 3D 模型…');
  const gltf = await loader.loadAsync('./assets/ferrari.glb');
  const model = gltf.scene;

  let taillightMat = null;
  let steeringWheel = null;
  const wheelMeshes = {};

  model.traverse((obj) => {
    if (obj.name === 'steering_wheel') steeringWheel = obj;
    if (['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr'].includes(obj.name)) wheelMeshes[obj.name] = obj;
    if (!obj.isMesh) return;
    obj.castShadow = true;
    obj.receiveShadow = true;

    const m = obj.material;
    if (!m) return;
    if (m.name === 'Body_Color') {
      obj.material = new THREE.MeshPhysicalMaterial({
        color: 0xb51118, metalness: 0.68, roughness: 0.22,
        clearcoat: 1.0, clearcoatRoughness: 0.06, envMapIntensity: 1.5,
      });
    } else if (m.name === 'Glass_Gray') {
      obj.material = new THREE.MeshPhysicalMaterial({
        color: 0x0f141a, metalness: 0.15, roughness: 0.06,
        transparent: true, opacity: 0.56, envMapIntensity: 1.8,
      });
    } else if (m.name === 'Taillight_Glass') {
      taillightMat = new THREE.MeshStandardMaterial({
        color: 0x8a0808, emissive: 0xff1616, emissiveIntensity: 0.25,
        roughness: 0.15, metalness: 0.1,
      });
      obj.material = taillightMat;
    } else if (m.name === 'metal_chrome') {
      obj.material = new THREE.MeshStandardMaterial({ color: 0xe6e8ec, metalness: 0.96, roughness: 0.14, envMapIntensity: 1.4 });
    } else if (m.name === 'Tires') {
      m.roughness = 0.85;
    }
  });

  // Ground contact ambient-occlusion shadow plane beneath the car
  const aoMat = new THREE.MeshBasicMaterial({
    map: assets.tex.ferrari_ao, transparent: true, opacity: 0.78, depthWrite: false,
  });
  // Multiply blending uses white as neutral; make sure texture wraps cleanly
  assets.tex.ferrari_ao.wrapS = assets.tex.ferrari_ao.wrapT = THREE.ClampToEdgeWrapping;
  const aoPlane = new THREE.Mesh(new THREE.PlaneGeometry(0.655 * 4, 1.3 * 4), aoMat);
  aoPlane.rotation.x = -Math.PI / 2;
  aoPlane.position.set(0, 0.03, 0.12);
  model.add(aoPlane);

  // Chassis root synced to CANNON.Body (COM sits 0.50m above tire contact patch)
  const COM_H = 0.50;
  const carRoot = new THREE.Group();
  model.position.set(0, -COM_H, 0);
  carRoot.add(model);
  scene.add(carRoot);

  // Reparent the 4 wheel nodes into dedicated pivot groups in carRoot local space
  const WHEEL_NAMES = ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr'];
  const WHEEL_SPEC = [
    { name: 'wheel_fl', x: -0.84, z: -1.155, front: true },
    { name: 'wheel_fr', x:  0.83, z: -1.155, front: true },
    { name: 'wheel_rl', x: -0.82, z:  1.495, front: false },
    { name: 'wheel_rr', x:  0.82, z:  1.495, front: false },
  ];
  const wheelPivots = [];
  for (const spec of WHEEL_SPEC) {
    const pivot = new THREE.Group();
    pivot.rotation.order = 'YXZ';
    const wNode = wheelMeshes[spec.name];
    if (wNode) {
      wNode.parent.remove(wNode);
      wNode.position.set(0, 0, 0);
      pivot.add(wNode);
    }
    carRoot.add(pivot);
    wheelPivots.push(pivot);
  }
  const steerBaseRot = steeringWheel ? steeringWheel.rotation.clone() : null;

  // Headlight subtle glow cones for realism in shadows / tunnels
  const headLight = new THREE.SpotLight(0xfff6e5, 0, 65, Math.PI / 5, 0.5, 1.5);
  headLight.position.set(0, 0.25, -2.0);
  headLight.target.position.set(0, -0.3, -18);
  carRoot.add(headLight, headLight.target);

  // ------------------------------------------------------------------ 2. Physics RaycastVehicle
  const chassisMat = new CANNON.Material('chassis');
  const chassisBody = new CANNON.Body({
    mass: 1450,
    material: chassisMat,
    linearDamping: 0.02,
    angularDamping: 0.22,
  });
  // Keep bottom of box collider 0.28m above tires so curbs/ramps never snag
  chassisBody.addShape(new CANNON.Box(new CANNON.Vec3(0.92, 0.36, 2.18)), new CANNON.Vec3(0, 0.16, 0.14));

  const vehicle = new CANNON.RaycastVehicle({
    chassisBody,
    indexRightAxis: 0,
    indexUpAxis: 1,
    indexForwardAxis: 2,
  });

  const WHEEL_RADIUS = 0.358;
  const CONN_Y = 0.14; // local to COM (0.50m above ground -> 0.64m world)
  const wheelDefaults = {
    radius: WHEEL_RADIUS,
    directionLocal: new CANNON.Vec3(0, -1, 0),
    suspensionStiffness: 38,
    suspensionRestLength: 0.34,
    frictionSlip: 2.65,
    dampingRelaxation: 4.6,
    dampingCompression: 3.6,
    maxSuspensionForce: 65000,
    rollInfluence: 0.14,
    axleLocal: new CANNON.Vec3(1, 0, 0),
    maxSuspensionTravel: 0.22,
    customSlidingRotationalSpeed: -30,
    useCustomSlidingRotationalSpeed: true,
  };

  for (const s of WHEEL_SPEC) {
    vehicle.addWheel({
      ...wheelDefaults,
      isFrontWheel: s.front,
      chassisConnectionPointLocal: new CANNON.Vec3(s.x, CONN_Y, s.z),
    });
  }
  vehicle.addToWorld(physWorld);

  // ------------------------------------------------------------------ 3. Skid mark trail pool
  const MAX_SKIDS = 900;
  const skidGeo = new THREE.BufferGeometry();
  const skidPos = new Float32Array(MAX_SKIDS * 6 * 3);
  skidGeo.setAttribute('position', new THREE.BufferAttribute(skidPos, 3));
  const skidMat = new THREE.MeshBasicMaterial({
    color: 0x101114, transparent: true, opacity: 0.42, depthWrite: false,
    side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4,
  });
  const skidMesh = new THREE.Mesh(skidGeo, skidMat);
  skidMesh.frustumCulled = false;
  scene.add(skidMesh);
  let skidHead = 0;
  const lastSkidPt = [null, null, null, null];

  function addSkidSegment(wheelIdx, pt, rightVec) {
    const prev = lastSkidPt[wheelIdx];
    if (!prev) { lastSkidPt[wheelIdx] = pt.clone(); return; }
    const dist = prev.distanceTo(pt);
    if (dist < 0.35) return;
    if (dist > 4.0) { lastSkidPt[wheelIdx] = pt.clone(); return; }
    const hw = 0.14;
    const rx = rightVec.x * hw, rz = rightVec.z * hw;
    const y0 = prev.y + 0.035, y1 = pt.y + 0.035;
    const base = skidHead * 18;
    // Two triangles forming a road-hugging quad
    const v = [
      prev.x - rx, y0, prev.z - rz,
      prev.x + rx, y0, prev.z + rz,
      pt.x + rx,   y1, pt.z + rz,
      prev.x - rx, y0, prev.z - rz,
      pt.x + rx,   y1, pt.z + rz,
      pt.x - rx,   y1, pt.z - rz,
    ];
    for (let k = 0; k < 18; k++) skidPos[base + k] = v[k];
    skidHead = (skidHead + 1) % MAX_SKIDS;
    skidGeo.attributes.position.needsUpdate = true;
    lastSkidPt[wheelIdx].copy(pt);
  }

  // Physics interpolation state (eliminates fixed-step stutter on 60/120/144Hz monitors)
  const prevPos = new THREE.Vector3();
  const currPos = new THREE.Vector3();
  const prevQuat = new THREE.Quaternion();
  const currQuat = new THREE.Quaternion();
  const prevSusp = [0.275, 0.275, 0.275, 0.275];
  const prevSteer = [0, 0, 0, 0];

  // Camera rig state (car-relative heading + smooth pullback, zero world-space lag jitter)
  const CAM_MODES = ['跟随视角', '远景视角', '引擎盖视角', '驾驶舱视角'];
  let camMode = 0;
  let orbitYaw = 0, orbitPitch = 0.14, orbitIdle = 99;
  let camYaw = 0, camPull = 0, camSmoothY = 0.62;
  const camLook = new THREE.Vector3();

  function capturePrevState() {
    prevPos.set(chassisBody.position.x, chassisBody.position.y, chassisBody.position.z);
    prevQuat.set(chassisBody.quaternion.x, chassisBody.quaternion.y, chassisBody.quaternion.z, chassisBody.quaternion.w);
    for (let i = 0; i < 4; i++) {
      prevSusp[i] = vehicle.wheelInfos[i].suspensionLength;
      prevSteer[i] = vehicle.wheelInfos[i].steering;
    }
  }

  // ------------------------------------------------------------------ 4. Spawn & Reset
  function placeAt(x, z, heading = 0) {
    const y = sampleHeight(x, z) + 0.62;
    chassisBody.position.set(x, y, z);
    chassisBody.velocity.set(0, 0, 0);
    chassisBody.angularVelocity.set(0, 0, 0);
    chassisBody.quaternion.setFromEuler(0, heading, 0);
    prevPos.set(x, y, z);
    currPos.set(x, y, z);
    prevQuat.set(chassisBody.quaternion.x, chassisBody.quaternion.y, chassisBody.quaternion.z, chassisBody.quaternion.w);
    currQuat.copy(prevQuat);
    carRoot.position.set(x, y, z);
    carRoot.quaternion.copy(currQuat);
    // Heading of forward vector (-sin(h), -cos(h)) in atan2(fx, fz) convention
    camYaw = Math.atan2(-Math.sin(heading), -Math.cos(heading));
    camPull = 0;
    camSmoothY = y;
    orbitYaw = 0; orbitPitch = 0.14;
    for (let i = 0; i < 4; i++) {
      lastSkidPt[i] = null;
      prevSusp[i] = 0.275;
      prevSteer[i] = 0;
    }
  }
  // Start on a downtown avenue looking north toward the skyscrapers & highway gantry
  placeAt(3.5, 45, 0);

  // ------------------------------------------------------------------ 5. Driving state
  const state = {
    steer: 0,
    speedKmh: 0,
    fwdSpeed: 0,
    gear: 1,       // -1 = R, 0 = N, 1..6
    rpm: 0.14,     // 0..1
    shiftTimer: 0,
    throttle: 0,
    braking: false,
    skidIntensity: 0,
    onRoad: true,
    wheelSpins: [0, 0, 0, 0],
  };

  const tmpFwd = new THREE.Vector3();
  const tmpRight = new THREE.Vector3();
  const tmpUp = new THREE.Vector3();
  const tmpVel = new THREE.Vector3();
  const tmpQ = new THREE.Quaternion();
  const tmpP = new THREE.Vector3();
  const tmpHit = new THREE.Vector3();

  function stepControl(dt, input) {
    tmpQ.set(chassisBody.quaternion.x, chassisBody.quaternion.y, chassisBody.quaternion.z, chassisBody.quaternion.w);
    tmpFwd.set(0, 0, -1).applyQuaternion(tmpQ);
    tmpRight.set(1, 0, 0).applyQuaternion(tmpQ);
    tmpUp.set(0, 1, 0).applyQuaternion(tmpQ);
    tmpVel.set(chassisBody.velocity.x, chassisBody.velocity.y, chassisBody.velocity.z);

    const fwdSpeed = tmpVel.dot(tmpFwd); // m/s (+ = forward)
    const kmh = fwdSpeed * 3.6;
    const absKmh = Math.abs(kmh);
    state.fwdSpeed = fwdSpeed;
    state.speedKmh = kmh;

    // Surface check: smooth tarmac in city or on road ribbons, looser off-road grip on hills
    const cx = chassisBody.position.x, cz = chassisBody.position.z;
    const inCity = Math.abs(cx) <= CITY && Math.abs(cz) <= CITY;
    const rq = inCity ? null : roadQuery(cx, cz);
    const onRoad = inCity || (rq !== null && rq.edge <= 0.6);
    state.onRoad = onRoad;

    // Speed-sensitive steering with smooth ramp & self-centering
    const targetSteer = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    const maxSteer = THREE.MathUtils.lerp(0.50, 0.13, Math.min(1, absKmh / 200));
    const steerRate = targetSteer !== 0 ? 4.8 : 6.5;
    state.steer += (targetSteer * maxSteer - state.steer) * Math.min(1, dt * steerRate);

    // Subtle counter-steer stabilization at high speed on straightaways
    vehicle.setSteeringValue(state.steer, 0);
    vehicle.setSteeringValue(state.steer, 1);

    // Throttle / Brake / Reverse logic (natural car feel: S brakes while moving forward, engages R once nearly stopped)
    let engineForce = 0;
    let brakeFront = 0, brakeRear = 0;
    let reversing = false;

    if (input.down && fwdSpeed > 1.2) {
      // Foot brake while moving forward
      brakeFront = 68;
      brakeRear = 54;
      state.braking = true;
      state.throttle = 0;
    } else if (input.down && fwdSpeed <= 1.2) {
      // Reverse gear
      reversing = true;
      state.gear = -1;
      state.braking = true;
      state.throttle = 0.6;
      if (absKmh < 48) engineForce = -4200;
    } else if (input.up) {
      if (fwdSpeed < -1.0) {
        brakeFront = 65; brakeRear = 55;
        state.braking = true;
        state.throttle = 0;
      } else {
        state.braking = false;
        state.throttle = 1;
        // Automatic 6-speed gearbox
        if (state.gear < 1) state.gear = 1;
        if (state.shiftTimer > 0) {
          state.shiftTimer -= dt;
        } else {
          if (state.gear < 6 && kmh > GEAR_MAX_KMH[state.gear - 1] * 0.94) {
            state.gear++;
            state.shiftTimer = 0.11;
          } else if (state.gear > 1 && kmh < GEAR_MAX_KMH[state.gear - 2] * 0.68) {
            state.gear--;
            state.shiftTimer = 0.08;
          }
        }
        const ratio = GEAR_RATIOS[state.gear - 1];
        const maxForGear = GEAR_MAX_KMH[state.gear - 1];
        const band = THREE.MathUtils.clamp(kmh / maxForGear, 0, 1.05);
        // Torque curve: punchy low-mid, strong pull near redline, tapers at top speed
        const torqueMult = band > 0.98 ? Math.max(0, 1 - (band - 0.98) * 14) : (0.78 + 0.32 * Math.sin(band * Math.PI));
        engineForce = (state.shiftTimer > 0 ? 0.15 : 1.0) * 1650 * ratio * torqueMult;
      }
    } else {
      state.braking = false;
      state.throttle = 0;
      if (absKmh < 1.5) state.gear = 0;
      // Gentle engine braking / coasting resistance
      brakeFront = 3.2; brakeRear = 3.2;
    }

    // Handbrake (Space): lock rears + drop rear slip friction to initiate clean drifts!
    const baseGrip = onRoad ? 2.65 : 1.75;
    if (input.handbrake) {
      brakeRear = 78;
      state.braking = true;
      vehicle.wheelInfos[0].frictionSlip = baseGrip * 1.05;
      vehicle.wheelInfos[1].frictionSlip = baseGrip * 1.05;
      vehicle.wheelInfos[2].frictionSlip = 0.78;
      vehicle.wheelInfos[3].frictionSlip = 0.78;
      engineForce *= 0.25;
    } else {
      vehicle.wheelInfos[0].frictionSlip = baseGrip * 1.02;
      vehicle.wheelInfos[1].frictionSlip = baseGrip * 1.02;
      vehicle.wheelInfos[2].frictionSlip = baseGrip * 0.98;
      vehicle.wheelInfos[3].frictionSlip = baseGrip * 0.98;
    }

    // Apply rear-biased AWD (78% rear, 22% front) for great sports handling + mountain climbing
    const fFront = engineForce * 0.22;
    const fRear = engineForce * 0.78;
    vehicle.applyEngineForce(fFront, 0);
    vehicle.applyEngineForce(fFront, 1);
    vehicle.applyEngineForce(fRear, 2);
    vehicle.applyEngineForce(fRear, 3);

    vehicle.setBrake(brakeFront, 0);
    vehicle.setBrake(brakeFront, 1);
    vehicle.setBrake(brakeRear, 2);
    vehicle.setBrake(brakeRear, 3);

    // Realistic aerodynamic drag + high-speed downforce + gentle off-road drag
    const speedSq = tmpVel.lengthSq();
    if (speedSq > 1) {
      const sp = Math.sqrt(speedSq);
      const dragCoef = onRoad ? 0.40 : 1.15;
      const dragForce = dragCoef * speedSq;
      chassisBody.applyForce(
        new CANNON.Vec3(-tmpVel.x / sp * dragForce, -0.55 * speedSq, -tmpVel.z / sp * dragForce),
        chassisBody.position,
      );
    }

    // RPM estimate for tachometer + engine sound
    let targetRpm = 0.13;
    if (reversing) {
      targetRpm = 0.22 + Math.min(0.65, absKmh / 55);
    } else if (state.gear >= 1) {
      const lo = state.gear === 1 ? 0 : GEAR_MAX_KMH[state.gear - 2] * 0.58;
      const hi = GEAR_MAX_KMH[state.gear - 1];
      targetRpm = THREE.MathUtils.clamp(0.18 + ((absKmh - lo) / Math.max(10, hi - lo)) * 0.78, 0.15, 0.98);
      if (state.throttle > 0 && absKmh < 12) targetRpm = Math.max(targetRpm, 0.38);
    }
    state.rpm += (targetRpm - state.rpm) * Math.min(1, dt * 10);

    // Anti-flip soft self-righting if car somehow rolls upside down
    if (tmpUp.y < 0.2 && absKmh < 8) {
      const p = nearestRoadPose(cx, cz);
      placeAt(p.x, p.z, p.heading);
    }

    // Prevent driving deep underwater in Mirror Lake (soft shallow water drag)
    if (chassisBody.position.y < -2.4) {
      chassisBody.velocity.scale(0.92, chassisBody.velocity);
    }
  }

  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function syncVisuals(dt, camera, alpha = 1) {
    currPos.set(chassisBody.position.x, chassisBody.position.y, chassisBody.position.z);
    currQuat.set(chassisBody.quaternion.x, chassisBody.quaternion.y, chassisBody.quaternion.z, chassisBody.quaternion.w);
    carRoot.position.lerpVectors(prevPos, currPos, alpha);
    carRoot.quaternion.slerpQuaternions(prevQuat, currQuat, alpha);

    tmpRight.set(1, 0, 0).applyQuaternion(carRoot.quaternion);
    let maxSkid = 0;

    for (let i = 0; i < 4; i++) {
      const wi = vehicle.wheelInfos[i];
      const pivot = wheelPivots[i];
      const conn = wi.chassisConnectionPointLocal;
      // Smoothly interpolated wheel suspension & steering
      const susp = THREE.MathUtils.lerp(prevSusp[i], wi.suspensionLength, alpha);
      const steerA = THREE.MathUtils.lerp(prevSteer[i], wi.steering, alpha);
      pivot.position.set(conn.x, conn.y - susp, conn.z);
      state.wheelSpins[i] -= (state.fwdSpeed * dt) / WHEEL_RADIUS;
      pivot.rotation.y = steerA;
      pivot.rotation.x = state.wheelSpins[i];

      // Tire skid marks when drifting / hard braking on road
      const slip = wi.isInContact ? (1 - wi.skidInfo) : 0;
      const speedGate = Math.abs(state.speedKmh) > 18;
      if (wi.isInContact && speedGate && (slip > 0.25 || (state.braking && i >= 2 && wi.frictionSlip < 1.2))) {
        maxSkid = Math.max(maxSkid, Math.min(1, slip * 1.4 + (wi.frictionSlip < 1.2 ? 0.65 : 0)));
        tmpHit.set(wi.raycastResult.hitPointWorld.x, wi.raycastResult.hitPointWorld.y, wi.raycastResult.hitPointWorld.z);
        addSkidSegment(i, tmpHit, tmpRight);
      } else {
        lastSkidPt[i] = null;
      }
    }
    state.skidIntensity += (maxSkid - state.skidIntensity) * Math.min(1, dt * 12);

    if (taillightMat) {
      taillightMat.emissiveIntensity = state.braking ? 3.2 : 0.35;
    }
    if (steeringWheel && steerBaseRot) {
      steeringWheel.rotation.set(steerBaseRot.x, steerBaseRot.y, steerBaseRot.z + state.steer * 2.4);
    }

    updateCamera(dt, camera);
  }

  function updateCamera(dt, camera) {
    tmpFwd.set(0, 0, -1).applyQuaternion(carRoot.quaternion);
    tmpUp.set(0, 1, 0).applyQuaternion(carRoot.quaternion);
    tmpRight.set(1, 0, 0).applyQuaternion(carRoot.quaternion);

    // Auto-recenter free mouse orbit after 2.5s when driving
    orbitIdle += dt;
    if (orbitIdle > 2.5 && Math.abs(state.speedKmh) > 5) {
      const rec = 1 - Math.exp(-3.0 * dt);
      orbitYaw += (0 - orbitYaw) * rec;
      orbitPitch += (0.14 - orbitPitch) * rec;
    }

    const absKmh = Math.abs(state.speedKmh);
    const targetFov = (camMode >= 2 ? 64 : 56) + Math.min(15, (absKmh / 240) * 15);
    camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-5.0 * dt));
    camera.updateProjectionMatrix();

    if (camMode === 0 || camMode === 1) {
      // Car-relative chase camera: smoothly tracks heading angle & gentle speed pullback,
      // anchored directly to the interpolated car position so acceleration NEVER jitters.
      const baseDist = camMode === 0 ? 5.9 : 8.6;
      const height = camMode === 0 ? 1.85 : 2.95;

      const carHeading = Math.atan2(tmpFwd.x, tmpFwd.z);
      // At speed, blend slightly toward velocity vector for natural drift sweep
      let targetYaw = carHeading;
      if (absKmh > 18) {
        const vx = chassisBody.velocity.x, vz = chassisBody.velocity.z;
        const velHeading = Math.atan2(vx, vz);
        const diff = wrapAngle(velHeading - carHeading);
        if (Math.abs(diff) < 1.2) targetYaw = carHeading + diff * 0.35;
      }
      const yawLerp = 1 - Math.exp(-(absKmh > 10 ? 7.5 : 4.5) * dt);
      camYaw = wrapAngle(camYaw + wrapAngle(targetYaw - camYaw) * yawLerp);

      // Gentle dynamic pullback during hard acceleration (0..0.85m, never fights physics steps)
      const targetPull = (state.throttle > 0.1 ? 0.45 : 0) + Math.min(0.55, (absKmh / 240) * 0.55);
      camPull += (targetPull - camPull) * (1 - Math.exp(-4.0 * dt));

      const dist = baseDist + camPull;
      const viewYaw = camYaw + orbitYaw;
      const cx = carRoot.position.x - Math.sin(viewYaw) * dist * Math.cos(orbitPitch);
      const cz = carRoot.position.z - Math.cos(viewYaw) * dist * Math.cos(orbitPitch);

      // Smooth vertical elevation so small suspension bumps don't bounce the horizon
      const wantY = carRoot.position.y;
      camSmoothY += (wantY - camSmoothY) * (1 - Math.exp(-12.0 * dt));
      const groundAtCam = sampleHeight(cx, cz);
      const cy = Math.max(groundAtCam + 0.9, camSmoothY + height + Math.sin(orbitPitch) * dist * 0.55);

      camera.position.set(cx, cy, cz);
      camLook.set(
        carRoot.position.x + Math.sin(camYaw) * 4.5,
        camSmoothY + 0.85,
        carRoot.position.z + Math.cos(camYaw) * 4.5,
      );
      camera.lookAt(camLook);
    } else if (camMode === 2) {
      // Hood cam
      camera.position.copy(carRoot.position)
        .addScaledVector(tmpUp, 0.72)
        .addScaledVector(tmpFwd, 0.55);
      camLook.copy(camera.position).addScaledVector(tmpFwd, 25).addScaledVector(tmpUp, -0.4);
      camera.lookAt(camLook);
    } else {
      // Cockpit driver's seat cam (left-hand drive)
      camera.position.copy(carRoot.position)
        .addScaledVector(tmpUp, 0.56)
        .addScaledVector(tmpRight, -0.35)
        .addScaledVector(tmpFwd, -0.05);
      camLook.copy(camera.position).addScaledVector(tmpFwd, 25).addScaledVector(tmpUp, -0.35);
      camera.lookAt(camLook);
    }
  }

  return {
    root: carRoot,
    body: chassisBody,
    state,
    capturePrevState,
    stepControl,
    syncVisuals,
    placeAt,
    resetToNearestRoad() {
      const p = nearestRoadPose(chassisBody.position.x, chassisBody.position.z);
      placeAt(p.x, p.z, p.heading);
    },
    cycleCamera() {
      camMode = (camMode + 1) % CAM_MODES.length;
      orbitYaw = 0; orbitPitch = 0.14;
      return CAM_MODES[camMode];
    },
    orbit(dx, dy) {
      orbitYaw -= dx * 0.006;
      orbitPitch = THREE.MathUtils.clamp(orbitPitch + dy * 0.004, -0.1, 0.75);
      orbitIdle = 0;
    },
  };
}
