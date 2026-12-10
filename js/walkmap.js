// 보행 가능 지도 — 화면의 실제 설비 형상(가공기 · 측정실 · 선반 · 펜스 · 로봇 받침 …)을 바닥 격자에 찍어 두고,
// 걸어 다니는 이동체(휴머노이드 · 정비원 · 사족보행)가 설비를 가로지르는 길을 잡으면 설비를 돌아가는 길로 바꾼다 (js/sim.js Mover.update · yieldTo)
//  · 정해 둔 길(통로 · 정비 자리 · 도크 앞)은 형상과 맞춰 둔 것이라 그대로 간다 — 하던 일을 다른 자리에서 이어 가거나(재개), 막혀서 옆으로 비켜서거나,
//    현장 이벤트를 피해 돌아갈 때처럼 그때그때 만든 직선 구간이 설비를 지나는 경우만 잡는다
//  · 지도는 화면(Three.js 장면)에서 만든다 — 화면 없는 실행(테스트 · 디지털트윈 예측)에는 지도가 없고 동작도 그대로다
// 격자: H m · occ = 몸이 닿는 높이(Y0 ~ Y1)에 형상이 있는 칸 · near = 그 주변 PAD m (몸 반지름) 안
const H = 0.2, Y0 = 0.11, Y1 = 1.7, PAD = 0.3, PADW = 0.6, PAD2 = 0.9;   // PADW: 몸이 긴 사족보행이 지나갈 때 두는 여유

export class WalkMap {
  constructor(x0, z0, w, h) { this.x0 = x0; this.z0 = z0; this.w = w; this.h = h; this.occ = new Uint8Array(w * h); this.near = new Uint8Array(w * h); }
  ix(x) { return Math.floor((x - this.x0) / H); }
  iz(z) { return Math.floor((z - this.z0) / H); }
  at(g, x, z) { const i = this.ix(x), j = this.iz(z); return i < 0 || j < 0 || i >= this.w || j >= this.h ? 0 : g[j * this.w + i]; }
  solid(x, z) { return this.at(this.occ, x, z) === 1; }          // 설비 형상 위
  tight(x, z) { return this.at(this.near, x, z) >= 1; }          // 몸 반지름 안에 설비 (near 1 = PAD 안 · 2 = PAD2 안까지 포함해 본 값은 roomy)
  roomy(x, z) { return this.at(this.near, x, z) === 0; }         // 서서 일할 만큼(PAD2) 떨어진 자리
  // 형상을 찍은 뒤 한 번: 주변 칸 표시 (1 = PAD 안 · 2 = PAD2 안)
  seal() {
    const { w, h, occ, near } = this, r1 = Math.ceil(PAD / H), r2 = Math.ceil(PAD2 / H);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      if (!occ[j * w + i]) continue;
      for (let dj = -r2; dj <= r2; dj++) for (let di = -r2; di <= r2; di++) {
        const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= w || b >= h) continue;
        const d = Math.hypot(di, dj) * H, k = b * w + a;
        if (d <= PAD) near[k] = 1; else if (d <= PADW) { if (near[k] !== 1) near[k] = 3; } else if (d <= PAD2 && !near[k]) near[k] = 2;
      }
    }
    return this;
  }
  free(x, z) { const v = this.at(this.near, x, z); return v !== 1; }
  open(x, z) { const v = this.at(this.near, x, z); return v === 0 || v === 2; }   // 사족보행이 지나갈 수 있는 칸 (PADW 밖)   // 걸어 지나갈 수 있는 칸 (PAD 밖)
  // a → b 직선이 설비 몸통을 지나는 길이(m). 양 끝 ex m 안은 보지 않는다 (정비 자리 · 도크처럼 설비에 붙은 출발 · 도착 자리)
  crossing(a, b, exA = 1.2, exB = exA, lat = 0.3) {
    const L = Math.hypot(b.x - a.x, b.z - a.z); if (L < exA + exB + 0.15) return 0;
    const ux = (b.x - a.x) / L, uz = (b.z - a.z) / L; let bad = 0;
    for (let t = exA; t <= L - exB; t += 0.15) {
      const x = a.x + ux * t, z = a.z + uz * t;
      if (this.solid(x, z) || this.solid(x - uz * lat, z + ux * lat) || this.solid(x + uz * lat, z - ux * lat) || lat > 0.4 && (this.solid(x - uz * lat / 2, z + ux * lat / 2) || this.solid(x + uz * lat / 2, z - ux * lat / 2))) bad += 0.15;
    }
    return bad;
  }
  clear(a, b, wide = false) {   // a → b 직선이 모두 걸을 수 있는 칸인가 (꺾는 점 줄이기용)
    const L = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(1, Math.ceil(L / (H * 0.5)));
    for (let k = 0; k <= n; k++) { const x = a.x + (b.x - a.x) * k / n, z = a.z + (b.z - a.z) * k / n; if (wide ? !this.open(x, z) : !this.free(x, z)) return false; }
    return true;
  }
  // p에서 가장 가까운 조건(ok)에 맞는 칸 가운데 (r m 안) — 없으면 null
  nearest(p, r = 2, ok = (x, z) => this.free(x, z)) {
    if (ok(p.x, p.z)) return { x: p.x, z: p.z };
    const n = Math.ceil(r / H), ci = this.ix(p.x), cj = this.iz(p.z); let best = null, bd = Infinity;
    for (let dj = -n; dj <= n; dj++) for (let di = -n; di <= n; di++) {
      const x = this.x0 + (ci + di + 0.5) * H, z = this.z0 + (cj + dj + 0.5) * H, d = Math.hypot(x - p.x, z - p.z);
      if (d < bd && d <= r && ok(x, z)) { bd = d; best = { x, z }; }
    }
    return best;
  }
  // 설비를 돌아가는 길 (A* · 8방향 · 모서리를 스치지 않게) — a → b 사이에 넣을 꺾는 점들. 길이 없으면 null
  plan(a, b, wide = false) {   // wide: 사족보행 — 설비에서 PADW 넘게 떨어진 칸으로만
    const okc = wide ? (x, z) => this.open(x, z) : (x, z) => this.free(x, z), s = this.nearest(a, 2.5, okc), g = this.nearest(b, 2.5, okc); if (!s || !g) return null;
    const M = 14, i0 = Math.max(0, this.ix(Math.min(s.x, g.x) - M)), i1 = Math.min(this.w - 1, this.ix(Math.max(s.x, g.x) + M)), j0 = Math.max(0, this.iz(Math.min(s.z, g.z) - M)), j1 = Math.min(this.h - 1, this.iz(Math.max(s.z, g.z) + M));
    const W = i1 - i0 + 1, Hh = j1 - j0 + 1, N = W * Hh, id = (i, j) => (j - j0) * W + (i - i0), fr = (i, j) => i >= i0 && i <= i1 && j >= j0 && j <= j1 && (wide ? this.near[j * this.w + i] % 2 === 0 : this.near[j * this.w + i] !== 1);
    const si = this.ix(s.x), sj = this.iz(s.z), gi = this.ix(g.x), gj = this.iz(g.z); if (!fr(si, sj) || !fr(gi, gj)) return null;
    const dist = new Float32Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), heap = [];
    const push = (k, f) => { heap.push([f, k]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
    const pop = () => { const t = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let c = 0; for (;;) { let n = c * 2 + 1; if (n >= heap.length) break; if (n + 1 < heap.length && heap[n + 1][0] < heap[n][0]) n++; if (heap[c][0] <= heap[n][0]) break; [heap[c], heap[n]] = [heap[n], heap[c]]; c = n; } } return t; };
    const hh = (i, j) => Math.hypot(i - gi, j - gj);
    dist[id(si, sj)] = 0; push(id(si, sj), hh(si, sj));
    const goal = id(gi, gj); let found = false;
    while (heap.length) {
      const [, k] = pop(); if (k === goal) { found = true; break; }
      const i = (k % W) + i0, j = Math.floor(k / W) + j0, d = dist[k];
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue; const ni = i + di, nj = j + dj; if (!fr(ni, nj)) continue;
        if (di && dj && (!fr(i + di, j) || !fr(i, j + dj))) continue;
        const nk = id(ni, nj), nd = d + (di && dj ? 1.4142 : 1);
        if (nd < dist[nk]) { dist[nk] = nd; prev[nk] = k; push(nk, nd + hh(ni, nj)); }
      }
    }
    if (!found) return null;
    const cells = []; for (let k = goal; k >= 0; k = prev[k]) cells.push({ x: this.x0 + ((k % W) + i0 + 0.5) * H, z: this.z0 + (Math.floor(k / W) + j0 + 0.5) * H });
    cells.reverse();
    // 꺾는 점 줄이기: 보이는 가장 먼 칸으로 곧게
    const out = []; let c = 0;
    while (c < cells.length - 1) { let n = cells.length - 1; while (n > c + 1 && !this.clear(cells[c], cells[n], wide)) n--; out.push(cells[n]); c = n; }
    return out;
  }
}

// 장면에서 지도 만들기 (THREE: three.js 모듈 — 이 파일은 화면 없는 테스트에서도 읽으므로 직접 가져오지 않는다). skip: 움직이는 것들의 뿌리 객체(이동체 · 운반 중 대상물 · 드론 …) — 그 아래 메시는 찍지 않는다
export function buildWalkMap(THREE, scene, skip, bounds, keepOut = []) {
  const { x0, x1, z0, z1 } = bounds, map = new WalkMap(x0, z0, Math.ceil((x1 - x0) / H), Math.ceil((z1 - z0) / H));
  const skipSet = new Set(skip.filter(Boolean)), inv = new THREE.Matrix4(), v = new THREE.Vector3(), box = new THREE.Box3();
  const hidden = (o) => { for (let p = o; p; p = p.parent) if (!p.visible || skipSet.has(p)) return true; return false; };
  scene.updateMatrixWorld(true);
  scene.traverse((m) => {
    if (!m.isMesh || !m.geometry || m.isInstancedMesh || m.isBatchedMesh || m.userData.instanced || m.userData.flexible) return;
    const mt = Array.isArray(m.material) ? m.material[0] : m.material;
    if (mt && (mt.blending === THREE.AdditiveBlending || (mt.transparent && mt.depthWrite === false) || (mt.transparent && mt.opacity < 0.15))) return;   // 빛 · 바닥 표시 · 효과 (유리벽은 찍는다)
    if (hidden(m)) return;
    const g = m.geometry; if (!g.boundingBox) g.computeBoundingBox(); const b = g.boundingBox; if (!b || !isFinite(b.min.x)) return;
    box.copy(b).applyMatrix4(m.matrixWorld);
    if (box.max.y < Y0 + 0.02 || box.min.y > Y1 || box.max.y - Math.max(box.min.y, 0) < 0.03 && box.max.y < 0.3) return;   // 바닥 판 · 머리 위 구조물
    if (box.max.x - box.min.x > 40 || box.max.z - box.min.z > 40) return;   // 건물 바닥 · 지붕
    inv.copy(m.matrixWorld).invert();
    const e = m.matrixWorld.elements, sx = Math.hypot(e[0], e[1], e[2]) || 1, sy = Math.hypot(e[4], e[5], e[6]) || 1, sz = Math.hypot(e[8], e[9], e[10]) || 1, tol = [H * 0.5 / sx, H * 0.5 / sy, H * 0.5 / sz];
    const ya = Math.max(Y0, box.min.y), yb = Math.min(Y1, box.max.y), ys = [ya, (ya + yb) / 2, yb];
    const ia = Math.max(0, map.ix(box.min.x)), ib = Math.min(map.w - 1, map.ix(box.max.x)), ja = Math.max(0, map.iz(box.min.z)), jb = Math.min(map.h - 1, map.iz(box.max.z));
    for (let j = ja; j <= jb; j++) for (let i = ia; i <= ib; i++) {
      const k = j * map.w + i; if (map.occ[k]) continue;
      const x = x0 + (i + 0.5) * H, z = z0 + (j + 0.5) * H;
      for (const y of ys) {   // 기울어진 형상(대각 컨베이어 · 돌려 놓은 설비): 칸 가운데가 형상의 방향 상자 안일 때만
        v.set(x, y, z).applyMatrix4(inv);
        if (v.x >= b.min.x - tol[0] && v.x <= b.max.x + tol[0] && v.y >= b.min.y - tol[1] && v.y <= b.max.y + tol[1] && v.z >= b.min.z - tol[2] && v.z <= b.max.z + tol[2]) { map.occ[k] = 1; break; }
      }
    }
  });
  // 들어가지 않는 구역(셀 작업 구역 — 안에서 AMMR · AMR이 움직인다): 형상이 없어도 막힌 칸으로
  for (const r of keepOut) for (let j = Math.max(0, map.iz(r.z0)); j <= Math.min(map.h - 1, map.iz(r.z1)); j++) for (let i = Math.max(0, map.ix(r.x0)); i <= Math.min(map.w - 1, map.ix(r.x1)); i++) map.occ[j * map.w + i] = 1;
  return map.seal();
}
