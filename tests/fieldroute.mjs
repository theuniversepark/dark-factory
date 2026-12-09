// 현장 이벤트 대응 휴머노이드의 최단 경로 검증 — 현장 앞뒤 통로 가운데 가까운 쪽으로 들어가고(왼쪽 끝 세로 통로로 돌아가지 않음),
// 통로에서 현장까지는 셀 · 투입구 · 적재장을 비켜 가며, 처리 뒤 온 길로 통로까지 돌아오는지. 실행: npm test
import { zoneLine } from '../js/line.js';
import { Simulation, AISLE } from '../js/sim.js';
import { FactoryAgent } from '../js/agent.js';
let pass = 0, fail = 0;
const check = (name, ok, info = '') => { ok ? pass++ : fail++; console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`); };
console.log('== 현장 이벤트 대응 최단 경로 (피지컬AI)');
// [이벤트 x, z, 들어갈 통로, 걷는 거리 상한(m)] — 상한은 예전 경로(정밀조립 통로 F·B로만 접근)보다 충분히 짧은 값
const cases = [[4.6, 17.7, 'FF', 60], [6.9, 27.0, 'FF', 60], [-7.0, -17.2, 'BB', 70], [10.5, -15.8, 'BB', 88], [0, 3, 'F', 75], [10, -4, 'B', 75]];
let aisleOk = 0, short = 0, clear = 0, hits = 0, back = 0; const info = [];
for (const [x, z, aisle, max] of cases) {
  const s = new Simulation('dark', 4, { line: zoneLine(), quiet: true }), ag = new FactoryAgent(s);
  for (let t = 0; t < 120; t += 0.1) { s.step(0.1); ag.update(0.1); }
  const ev = s.injectFieldEvent('debris', x, z), blocks = s.fieldBlocks(); let m = null, d0 = null, entry = null, walked = 0, returned = false;
  for (let t = 0; t < 500; t += 0.1) {
    s.step(0.1); ag.update(0.1);
    if (!m && ev.responder) m = s.movers.find((k) => k.id === ev.responder);
    if (!m) continue;
    if (m.tool && d0 == null) d0 = m.dist;   // 정비실에서 도구를 챙긴 뒤부터 잰다 (하던 일을 멈추고 오는 거리는 빼고)
    const go = m.steps[0]?.go;
    if (!ev.cleared && go?.name?.endsWith('앞 통로')) entry = go;
    if (m.tool && blocks.some((b) => Math.abs(m.x - b.x) < b.hx && Math.abs(m.z - b.z) < b.hz)) hits++;   // 도구를 든 동안(현장 오가는 길) 셀 · 투입구 · 적재장 위를 지나지 않는다
    if (ev.cleared && !walked) walked = m.dist - d0;
    if (ev.cleared && entry && Math.hypot(m.x - entry.x, m.z - entry.z) < 0.3) returned = true;
    if (ev.cleared && m.idle) break;
  }
  if (entry?.aisle === aisle && Math.abs(entry.z - AISLE[aisle]) < 0.01) aisleOk++;
  if (ev.cleared && walked > 0 && walked < max) short++;
  if (ev.cleared) clear++; if (returned) back++;
  info.push(`(${x}, ${z}) ${entry?.aisle ?? '-'} ${walked.toFixed(0)}m`);
}
check('모든 이벤트 처리 완료', clear === cases.length, `${clear}/${cases.length}건`);
check('현장에 가까운 통로로 접근 (확장 Zone은 바깥 시설 통로 · 정밀조립Zone은 현장 쪽 통로)', aisleOk === cases.length, info.join(' · '));
check('걷는 거리가 예전 경로보다 짧음', short === cases.length, `${short}/${cases.length}건`);
check('현장을 오가는 길이 셀 · 투입구 · 적재장을 지나지 않음', hits === 0, `${hits}회`);
check('처리 뒤 온 길로 통로까지 돌아옴', back === cases.length, `${back}/${cases.length}건`);
console.log(`\n결과: ${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
