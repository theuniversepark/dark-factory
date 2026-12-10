// 보행 가능 지도(js/walkmap.js) 검증 — 걸어 다니는 이동체(휴머노이드 · 사족보행)가 설비를 가로지르는 직선 구간을 설비를 돌아가는 길로 바꾸는지,
// 막혀서 옆으로 비켜설 때 설비 안으로 들어가지 않는지, 현장 처리 자리가 설비에 붙어 있으면 빈 자리로 옮기는지. 지도는 앱에서는 화면의 실제 형상으로 만들고, 여기서는 직접 찍는다. 실행: npm test
import { zoneLine } from '../js/line.js';
import { Simulation } from '../js/sim.js';
import { FactoryAgent } from '../js/agent.js';
import { WalkMap } from '../js/walkmap.js';
let pass = 0, fail = 0;
const check = (name, ok, info = '') => { ok ? pass++ : fail++; console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`); };
const H = 0.2, mk = (rects) => { const W = new WalkMap(-60, -50, 600, 500); for (const r of rects) for (let z = r.z0; z <= r.z1; z += H / 2) for (let x = r.x0; x <= r.x1; x += H / 2) W.occ[W.iz(z) * W.w + W.ix(x)] = 1; return W.seal(); };
const inRect = (r, x, z, pad = 0) => x > r.x0 - pad && x < r.x1 + pad && z > r.z0 - pad && z < r.z1 + pad;

console.log('== 지도');
{ const box = { x0: -2, x1: 2, z0: -1, z1: 1 }, W = mk([box]);
  check('형상 위 · 몸 반지름 안 · 떨어진 자리 구분', W.solid(0, 0) && !W.solid(3, 0) && W.tight(2.2, 0) && W.free(2.6, 0) && !W.roomy(2.6, 0) && W.roomy(3.2, 0));
  check('설비를 지나는 직선 길이 (끝 여유 구간 제외)', W.crossing({ x: -6, z: 0 }, { x: 6, z: 0 }) > 3.5 && W.crossing({ x: -6, z: 3 }, { x: 6, z: 3 }) === 0 && W.crossing({ x: -2.5, z: 0 }, { x: -1, z: 0 }) === 0);
  const P = W.plan({ x: -6, z: 0 }, { x: 6, z: 0 }), pts = [{ x: -6, z: 0 }, ...(P ?? []), { x: 6, z: 0 }];
  let hit = 0, len = 0; for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i], L = Math.hypot(b.x - a.x, b.z - a.z); len += L; for (let t = 0; t <= L; t += 0.05) if (inRect(box, a.x + (b.x - a.x) * t / L, a.z + (b.z - a.z) * t / L, 0.15)) hit++; }
  check('돌아가는 길: 설비를 지나지 않고 많이 돌지 않는다', !!P && hit === 0 && len < 16, `꺾는 점 ${P?.length} · ${len.toFixed(1)}m`);
  check('가장 가까운 빈 자리', (() => { const q = W.nearest({ x: 0, z: 0 }, 3.5, (x, z) => W.roomy(x, z)); return !!q && !inRect(box, q.x, q.z, 0.8) && Math.hypot(q.x, q.z) < 2.6; })());
  // 사족보행(wide): 설비에서 0.6m 넘게 떨어진 칸으로만 돌아간다
  const Q = W.plan({ x: -6, z: 0 }, { x: 6, z: 0 }, true), qp = [{ x: -6, z: 0 }, ...(Q ?? []), { x: 6, z: 0 }]; let qhit = 0;
  for (let i = 1; i < qp.length; i++) { const a = qp[i - 1], b = qp[i], L = Math.hypot(b.x - a.x, b.z - a.z); for (let t = 0; t <= L; t += 0.05) if (inRect(box, a.x + (b.x - a.x) * t / L, a.z + (b.z - a.z) * t / L, 0.4)) qhit++; }
  check('사족보행 길: 설비에서 0.4m 안으로 들어오지 않는다 · 넓게 본 직선 검사', !!Q && qhit === 0 && W.crossing({ x: -6, z: 1.6 }, { x: 6, z: 1.6 }) === 0 && W.crossing({ x: -6, z: 1.6 }, { x: 6, z: 1.6 }, 1.2, 1.2, 0.5) > 3);
  const wall = mk([{ x0: -8, x1: 8, z0: -8, z1: -7.6 }, { x0: -8, x1: 8, z0: 7.6, z1: 8 }, { x0: -8, x1: -7.6, z0: -8, z1: 8 }, { x0: 7.6, x1: 8, z0: -8, z1: 8 }]);
  check('사방이 막힌 곳은 길 없음(null) — 원래 길 그대로', wall.plan({ x: 0, z: 0 }, { x: 20, z: 0 }) === null); }

console.log('== 이동 (피지컬AI · 정비 휴머노이드)');
{ const s = new Simulation('dark', 4, { line: zoneLine(), quiet: true }), ag = new FactoryAgent(s);
  for (let t = 0; t < 30; t += 0.1) { s.step(0.1); ag.update(0.1); }
  const m = s.techs.find((t) => t.kind === 'humanoid' && t.idle), box = { x0: -32, x1: -30, z0: -14, z1: -12 };   // 뒤 통로 뒤 빈 바닥에 가상 설비 2 × 2m
  check('걸어 다니는 이동체만 보행 지도를 본다', !!m?.wm && s.carriers.every((c) => !c.wm) && s.vehicles.every((v) => !v.wm));
  // 지도가 없으면(화면 없는 실행) 곧게 간다 — 동작 그대로
  const walk = (W) => { s.walkmap = W; m.x = -36; m.z = -13; m.loc = { x: -36, z: -13, aisle: 'B', name: '시험 출발' }; m.walkFixes = 0;
    m.setTask('시험 이동', [{ go: { x: -26, z: -13, aisle: 'B', name: '시험 도착' }, via: [] }]); let hit = 0, n = 0;
    for (let t = 0; t < 60 && !m.idle; t += 0.1) { m.update(0.1); n++; if (inRect(box, m.x, m.z, 0.1)) hit++; }
    return { hit, done: m.idle && Math.hypot(m.x + 26, m.z + 13) < 0.05, fixes: m.walkFixes }; };
  const a = walk(null), b = walk(mk([box]));
  check('지도 없음: 직선 그대로 (가상 설비 자리를 지난다)', a.done && a.hit > 0 && !a.fixes, `${a.hit}틱`);
  check('지도 있음: 설비를 돌아 도착 (설비 위 0틱)', b.done && b.hit === 0 && b.fixes === 1, `${b.hit}틱 · 다시 잡은 구간 ${b.fixes}`);
  // 현장 처리 자리(soft)가 설비에 붙어 있으면 빈 자리로
  s.walkmap = mk([box]); m.x = -36; m.z = -13; m.loc = { x: -36, z: -13, aisle: 'B', name: '시험 출발' };
  m.setTask('시험 처리', [{ go: { x: -31, z: -13, aisle: 'B', name: '설비 안 자리' }, via: [], soft: true }]);
  for (let t = 0; t < 60 && !m.idle; t += 0.1) m.update(0.1);
  check('현장 처리 자리가 설비 안이면 떨어진 빈 자리에 선다', m.idle && !inRect(box, m.x, m.z, 0.8) && Math.hypot(m.x + 31, m.z + 13) < 3.6, `(${m.x.toFixed(1)}, ${m.z.toFixed(1)})`);
  // 현장 이벤트는 설비 형상 위에 만들지 않는다
  const Z = mk([{ x0: -60, x1: 60, z0: 10, z1: 48 }]); s.walkmap = Z;
  check('확장 Zone 현장 이벤트: 설비 형상 위에는 만들지 않는다', s.injectZoneEvent('adapt') === null);
  s.walkmap = null; }

console.log(`\n결과: ${pass} PASS / ${fail} FAIL`);
if (fail) process.exit(1);
