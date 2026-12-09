// 정지한 부품 묶어 그리기 — 움직이지 않는 메시를 재질별로 모아 BatchedMesh 하나로 그린다 (그리기 호출을 메시 수 → 재질 묶음 수로)
// 장면에 보이는 메시 약 2만 2천 개 중 93%가 정지해 있고, 그리기 호출 한 번에 약 1.4µs가 든다 (메인 화면 한 장에 색 2만 + 그림자 8천 번)
// 원래 메시는 장면에 그대로 둔다 (클릭 · 선택 · 위치 계산 · 자식 객체는 그대로) — 묶인 동안만 「시야 밖」으로 표시해 그리지 않고, 같은 자리를 묶음이 대신 그린다
//   · 묶는 대상: SCAN_MS마다 훑어 STILL번 연속 같은 자리에 있던 메시 (같은 재질 · 그림자 설정 · 구역 · 형상 자료 구성이 MIN개 이상)
//   · 푸는 때: 프레임마다 묶인 메시를 모두 확인 — 움직였거나, 숨겨졌거나, 장면에서 빠졌거나, 재질 · 형상 · 그림자 설정이 바뀌면 바로 원래 메시로 그린다
//   · 구역(CELL m 격자)별로 따로 묶는다 — 묶음도 시야 밖이면 통째로 빠지게 (보조 화면은 공장 일부만 본다)
// 묶지 않는 것: 반투명 재질 (그리는 순서를 물체마다 정해야 함) · 재질 여러 개를 쓰는 메시 · 직접 만든 셰이더 · 렌더 타깃을 읽는 재질 (전광판 화면) · 좌우 반전된 메시
//   · 시야 검사를 끈 메시 · 변형(스킨 · 모프) 메시 · 반지름 MIN_R 미만의 작은 부품 (멀리서는 js/viewcull.js가 빼고 그리는데, 묶으면 늘 그려져 삼각형만 늘어난다)
// on: false면 모두 풀고 예전처럼 그린다 (비교 확인용 · window.__twin.instancer)
import * as THREE from 'three';
import { CULL } from './viewcull.js';

const SCAN_MS = 2000;   // 묶을 대상을 다시 훑는 간격
const STILL = 2;        // 이만큼 연속으로 같은 자리면 정지로 본다
const MIN = 3;          // 묶음을 새로 만드는 최소 개수
const CELL = 16;        // 구역 격자 (m)
const MIN_R = 0.04;     // 이보다 작은 부품(월드 반지름 m)은 묶지 않는다
const AWAY = new THREE.Sphere(new THREE.Vector3(0, 1e7, 0), 0);   // 묶인 메시의 시야 검사용 범위 — 어느 카메라에도 걸리지 않는다 (그림자 지도 포함)
const BEFORE = THREE.Object3D.prototype.onBeforeRender, AFTER = THREE.Object3D.prototype.onAfterRender;
const MAT_OK = (m) => (m.isMeshStandardMaterial || m.isMeshBasicMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial) && !m.transparent && m.visible !== false && !m.wireframe
  && m.onBeforeCompile === THREE.Material.prototype.onBeforeCompile;

export class Instancer {
  constructor(scene) {
    this.scene = scene; this.on = true; this.root = new THREE.Group(); this.root.name = '__instanced'; this.root.matrixAutoUpdate = false;
    this.buckets = new Map(); this.members = []; this.dirty = new Set(); this.still = new WeakMap(); this.matOk = new WeakMap(); this.geoSig = new WeakMap();
    this.scanAt = 0; this.stamp = 0; this.frame = 0; this.syncedFrame = -1; this.stats = { members: 0, buckets: 0, freed: 0 };
    const prev = scene.onBeforeRender;
    scene.onBeforeRender = (...a) => { prev.apply(scene, a); if (this.syncedFrame !== this.frame) this.sync(!CULL.active); };   // 프레임의 첫 렌더 직전 (객체 위치 계산 뒤)
  }
  // 프레임 시작마다 부른다 — 그 프레임의 첫 렌더에서 한 번 확인
  tick() { this.frame++; }
  materialOk(mat) {
    let ok = this.matOk.get(mat);
    if (ok === undefined) { ok = MAT_OK(mat) && !Object.values(mat).some((v) => v?.isTexture && v.isRenderTargetTexture); this.matOk.set(mat, ok); }
    return ok;
  }
  // 형상 자료 구성 (속성 이름 · 크기 · 자료형 · 인덱스 유무) — 한 묶음 안에서는 같아야 한다. 묶을 수 없는 형상은 null
  signature(g) {
    let s = this.geoSig.get(g);
    if (s === undefined) {
      const A = g.attributes; s = null;
      if (A.position && !Object.keys(g.morphAttributes ?? {}).length && g.drawRange.start === 0 && g.drawRange.count === Infinity
        && !Object.values(A).some((a) => a.isInterleavedBufferAttribute || a.isInstancedBufferAttribute) && A.position.count > 0)
        s = `${g.index ? 'i' : 'n'}:${Object.keys(A).sort().map((k) => `${k}${A[k].itemSize}${A[k].normalized ? 'n' : ''}${A[k].array.constructor.name}`).join(',')}`;
      this.geoSig.set(g, s);
    }
    return s;
  }
  shown(o) {   // 조상까지 모두 보이고 장면에 붙어 있는가 — 같은 조상은 한 번의 확인에서 한 번만 따진다
    const st = this.stamp; let p = o, ok = true; const path = [];
    for (; p; p = p.parent) {
      if (p._ivStamp === st) { ok = p._ivOk; break; }
      path.push(p);
      if (!p.visible) { ok = false; break; }
      if (!p.parent) { ok = p === this.scene; break; }
    }
    for (const q of path) { q._ivStamp = st; q._ivOk = ok; }
    return ok;
  }
  // 묶인 메시 확인: 달라진 것은 풀어 준다 — vis: 숨김 여부도 확인 (보조 화면이 작은 물체를 잠깐 숨긴 채 그리는 중에는 위치 · 재질만 본다. 숨김은 그 프레임의 main.js 확인에서)
  sync(vis = true) {
    if (vis) this.syncedFrame = this.frame; this.stamp++;
    if (this.root.parent !== this.scene) this.scene.add(this.root);
    const M = this.members;
    for (let i = M.length - 1; i >= 0; i--) {
      const m = M[i], o = m.o, b = m.b, e = o.matrixWorld.elements, s = m.e;
      if (o.geometry !== m.g || o.material !== b.material || o.castShadow !== b.cast || o.receiveShadow !== b.recv || o.boundingSphere !== AWAY || o.renderOrder !== b.order
        || e[12] !== s[12] || e[13] !== s[13] || e[14] !== s[14] || e[0] !== s[0] || e[1] !== s[1] || e[2] !== s[2] || e[4] !== s[4] || e[5] !== s[5] || e[6] !== s[6] || e[8] !== s[8] || e[9] !== s[9] || e[10] !== s[10]
        || (vis && !this.shown(o))) this.free(i);
    }
    this.flush();
  }
  flush() {
    for (const b of this.dirty) { b.mesh.boundingSphere = null; b.mesh.boundingBox = null; if (!b.n) this.drop(b); }
    this.dirty.clear();
  }
  free(i) {
    const M = this.members, m = M[i], b = m.b, last = M.pop(); if (last !== m) M[i] = last;
    b.mesh.deleteInstance(m.id); b.n--;
    if (m.o.boundingSphere === AWAY) delete m.o.boundingSphere;
    m.o._inst = undefined; this.still.delete(m.o); this.dirty.add(b); this.stats.freed++;
  }
  drop(b) { this.buckets.delete(b.key); this.root.remove(b.mesh); b.mesh.dispose(); }
  make(key, list) {
    const o = list[0], geos = new Set(list.map((x) => x.geometry)); let v = 0, ix = 0;
    for (const g of geos) { v += g.attributes.position.count; ix += g.index ? g.index.count : 0; }
    const cap = Math.max(16, Math.ceil(list.length * 1.5)), vcap = Math.ceil(v * 1.5) + 64, icap = Math.ceil(ix * 1.5) + 64;
    const mesh = new THREE.BatchedMesh(cap, vcap, icap, o.material);
    mesh.perObjectFrustumCulled = false; mesh.sortObjects = false;   // 묶음째 시야 검사 (구역별 묶음) — 프레임마다 안의 부품을 하나씩 따지지 않는다
    mesh.castShadow = o.castShadow; mesh.receiveShadow = o.receiveShadow; mesh.renderOrder = o.renderOrder; mesh.matrixAutoUpdate = false; mesh.name = '__batch'; mesh.userData.instanced = true;
    mesh.raycast = () => {};   // 클릭 · 거리 재기는 원래 메시가 받는다
    const b = { key, mesh, n: 0, gid: new Map(), material: o.material, cast: o.castShadow, recv: o.receiveShadow, order: o.renderOrder, cap, vcap, icap, v: 0, ix: 0 };
    this.buckets.set(key, b); this.root.add(mesh); return b;
  }
  add(b, o) {
    const g = o.geometry, mesh = b.mesh; let gid = b.gid.get(g);
    if (gid === undefined) {
      const nv = g.attributes.position.count, ni = g.index ? g.index.count : 0;
      if (b.v + nv > b.vcap || b.ix + ni > b.icap) { b.vcap = (b.v + nv) * 2; b.icap = (b.ix + ni) * 2 + 64; mesh.setGeometrySize(b.vcap, b.icap); }   // 자리가 모자라면 두 배로
      gid = mesh.addGeometry(g); b.gid.set(g, gid); b.v += nv; b.ix += ni;
    }
    if (b.n >= b.cap) { b.cap *= 2; mesh.setInstanceCount(b.cap); }
    const id = mesh.addInstance(gid); mesh.setMatrixAt(id, o.matrixWorld);
    const m = { o, b, g, id, e: Float64Array.from(o.matrixWorld.elements) };
    b.n++; this.members.push(m); o._inst = m; o.boundingSphere = AWAY; this.dirty.add(b);
  }
  keyOf(o) {
    const mat = o.material, g = o.geometry, e = o.matrixWorld.elements;
    if (Array.isArray(mat) || !this.materialOk(mat)) return null;
    const sig = this.signature(g); if (!sig) return null;
    if (!g.boundingSphere) g.computeBoundingSphere();
    if (g.boundingSphere.radius * Math.max(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10])) < MIN_R) return null;
    return `${mat.id}|${o.castShadow ? 1 : 0}${o.receiveShadow ? 1 : 0}|${o.renderOrder}|${Math.floor(e[12] / CELL)},${Math.floor(e[14] / CELL)}|${sig}`;
  }
  // 묶을 대상 훑기 — 객체 위치 계산(scene.updateMatrixWorld) 뒤에 부른다 (SCAN_MS마다만 실제로 훑음)
  scan(now = performance.now(), force = false) {
    if (!this.on) { if (this.members.length) this.reset(); return; }
    if (!force && now - this.scanAt < SCAN_MS) return;
    this.scanAt = now;
    const wait = new Map(), root = this.root, still = this.still;
    const walk = (o) => {
      if (o === root || !o.visible) return;
      if (o.isMesh && !o._inst && !o.isInstancedMesh && !o.isSkinnedMesh && !o.isBatchedMesh && o.frustumCulled && o.boundingSphere === undefined && o.layers.mask === 1
        && !o.morphTargetInfluences && !o.customDepthMaterial && o.onBeforeRender === BEFORE && o.onAfterRender === AFTER && o.geometry?.attributes?.position) {
        const e = o.matrixWorld.elements; let s = still.get(o);
        if (!s) still.set(o, s = { e: Float64Array.from(e), n: 0 });
        else { let same = true; for (let i = 0; i < 16; i++) if (s.e[i] !== e[i]) { same = false; break; } if (same) s.n++; else { s.e.set(e); s.n = 0; } }
        if (s.n >= STILL && o.matrixWorld.determinant() > 0) {
          const key = this.keyOf(o);
          if (key) { const b = this.buckets.get(key); if (b) this.add(b, o); else { const w = wait.get(key); if (w) w.push(o); else wait.set(key, [o]); } }
        }
      }
      const C = o.children; for (let i = 0; i < C.length; i++) walk(C[i]);
    };
    walk(this.scene);
    for (const [key, list] of wait) if (list.length >= MIN) { const b = this.make(key, list); for (const o of list) this.add(b, o); }
    this.flush();
    if (this.root.parent !== this.scene) this.scene.add(this.root);
    this.stats.members = this.members.length; this.stats.buckets = this.buckets.size;
  }
  // 모두 풀기 — 장면을 다시 만들기 전(단계 전환 · 렌더 방식 변경)과 끌 때
  reset() {
    for (const m of this.members) { if (m.o.boundingSphere === AWAY) delete m.o.boundingSphere; m.o._inst = undefined; }
    for (const b of this.buckets.values()) { this.root.remove(b.mesh); b.mesh.dispose(); }
    this.members = []; this.buckets.clear(); this.dirty.clear(); this.still = new WeakMap(); this.scanAt = performance.now(); this.stats.members = this.stats.buckets = 0;
  }
}
