import * as THREE from 'three';

/** Tiny helper to accumulate non-indexed triangles and emit a BufferGeometry. */
export class GeoBuilder {
  constructor() { this.pos = []; this.nrm = []; this.uv = []; }
  vert(p, n, uv) {
    this.pos.push(p[0], p[1], p[2]);
    this.nrm.push(n[0], n[1], n[2]);
    this.uv.push(uv[0], uv[1]);
  }
  /** a,b,c,d counter-clockwise seen from the front. */
  quad(a, b, c, d, n, ua = [0, 0], ub = [1, 0], uc = [1, 1], ud = [0, 1]) {
    this.vert(a, n, ua); this.vert(b, n, ub); this.vert(c, n, uc);
    this.vert(a, n, ua); this.vert(c, n, uc); this.vert(d, n, ud);
  }
  /** Flat horizontal rectangle facing up (world-space UV / uvScale). */
  rectUp(x0, z0, x1, z1, y, uvScale = 1) {
    const s = 1 / uvScale;
    this.quad([x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0], [0, 1, 0],
      [x0 * s, -z1 * s], [x1 * s, -z1 * s], [x1 * s, -z0 * s], [x0 * s, -z0 * s]);
  }
  /** Vertical wall from (ax,az) to (bx,bz) (left→right seen from outside). */
  wall(ax, az, bx, bz, y0, y1, tileW, tileH) {
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz);
    const n = [-dz / L, 0, dx / L];
    const u1 = L / tileW, v0 = y0 / tileH, v1 = y1 / tileH;
    this.quad([ax, y0, az], [bx, y0, bz], [bx, y1, bz], [ax, y1, az], n, [0, v0], [u1, v0], [u1, v1], [0, v1]);
  }
  box(x0, z0, x1, z1, y0, y1, tileW, tileH, roof) {
    this.wall(x1, z1, x1, z0, y0, y1, tileW, tileH);
    this.wall(x0, z0, x0, z1, y0, y1, tileW, tileH);
    this.wall(x0, z1, x1, z1, y0, y1, tileW, tileH);
    this.wall(x1, z0, x0, z0, y0, y1, tileW, tileH);
    if (roof) roof.rectUp(x0, z0, x1, z1, y1, 4);
  }
  get empty() { return this.pos.length === 0; }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeBoundingSphere();
    return g;
  }
}
