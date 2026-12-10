// 제조 라인 시뮬레이션 엔진 — 렌더링과 분리되어 있어 헤드리스(고속 비교) 실행이 가능하다.
import { fr, bk, inExtraZone, BUILDING, AMR_LEAD, techAt, techLocal, techHeading, TECH_ROOM, TECH_ROOMS, ZONE_FAC, EXTRA_ZONES, zoneAt, ZONE_LABEL, zoneRect, INSP_CELLS, INSP_FAC, zoneDef, facOf } from './zonedefs.js';
import { ImpactTracker } from './impact.js';
import { CommandCenter } from './commands.js';
import { TruckYard, planForklift, YARD, SHIP } from './shipping.js';
// 출하 지게차 대기 자리: 오른쪽 벽 두 출하 도크(z −31 · −19) 사이 안쪽 — 오른쪽 세로 통로(x 30)·뒤쪽 시설 통로(z −30)를 비켜 주차
const SHIP_PARK = { x: SHIP.wallX - 7.5, z: -38 };   // 출하 도크(z −38) 앞 줄 왼쪽
import { InboundYard, planReceiver, WH, INBOUND, LOGI_DZ, XWH, xrackZ, MINILOAD, WH_RACK, XRACK } from './receiving.js';
import { PatrolDrone, MISSION_PRIO } from './drone.js';
import { planCCTV, CCTVAgent } from './cctv.js';
import { Private5G } from './net5g.js';
import { ProductTrace } from './trace.js';
import { SerialHub } from './serial.js';
import { QualityComm } from './qcomm.js';
import { SensorNet } from './sensors.js';
import { MachineMonitor } from './machmon.js';
import { WasherMonitor } from './washer.js';
import { CmmCellMonitor } from './cmmcell.js';
import { MatlCellMonitor } from './matlcell.js';
import { KitMonitor } from './kitcell.js';
import { SpsMonitor, SPS_GEO, SORT_AMMR } from './sps.js';
import { PACK_GEO, PACK_AMMR, PACK_EV } from './pack.js';
import { ZoneKpi } from './zonekpi.js';
import { CapaManager } from './capa.js';
import { FactoryOS } from './factoryos.js';
import { FacLedger } from './fac.js';
import { VLAPipeline } from './vla.js';
import { AIOSPipeline } from './aios.js';
import { SecurityLayer } from './security.js';
import { FleetControl } from './fleet.js';
import { Orchestrator, PRIORITY, prioOf } from './orchestrator.js';
import { MODE_CYCLE_MUL, AMMR, AMMR_FETCH, PARALLEL_GAIN, DEFAULT_LINE, buildStationDefs, linkPath, lineEdges, pathLength, pointAt, toWorld, isZone, ZONE_AMR, ZONE_MIXES, ZONE_PRODUCTS, FG_ZONE_CAP, fastenT, ZONE_WAIT, amrPark, amrEntrySlot, AMR_DOCK, amrDockVia, amrReturnVia } from './line.js';

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 시뮬레이션 고정 간격(초) — 화면 루프(main.js) · 3단계 비교 · 트윈 검증이 같은 간격으로 돌아야 같은 시드의 결과가 같다
export const SIM_DT = 0.1;
export const MODES = {
  traditional: {
    key: 'traditional', label: '레거시 공장', short: '레거시',
    cycleMul: MODE_CYCLE_MUL.traditional, cycleVar: 0.22, defectBase: 0.028, catchRate: 0.85, wearMul: 1.15,
    repairTime: 160, pmTime: 0, pmEnabled: false, alarmDelay: 10, andon: true,   // 설비 알람 자동 호출(안돈): 고장 발견·호출 35초 → 10초 — KPI 영향·개선 제안 적용 (2시간 × 시드 3 고장 정지 −12% · WIP −7%)
    vehicles: 1, vehicleKind: 'forklift', vehicleSpeed: 1.7, batteryDrain: 0, vehicleCap: 24,
    techs: 2, techKind: 'human', techSpeed: 1.3,
    reorderPoint: 3, shipBatch: 24, dispatchDelay: 25, releaseInterval: 7.5,
    lightingKW: 32, hvacKW: 26, agentActive: false,
  },
  smart: {
    key: 'smart', label: '자동화 공장', short: '자동화',
    cycleMul: MODE_CYCLE_MUL.smart, cycleVar: 0.08, defectBase: 0.015, catchRate: 0.98, wearMul: 1.0,
    repairTime: 90, pmTime: 45, pmEnabled: true, pmThreshold: 50, alarmDelay: 0,
    vehicles: 3, vehicleKind: 'agv', vehicleSpeed: 2.3, batteryDrain: 0.22, vehicleCap: 16, chargeAt: 30,
    techs: 1, techKind: 'human', techSpeed: 1.5,
    reorderPoint: 12, shipBatch: 12, dispatchDelay: 0, releaseInterval: 9,
    amrStage: 2,   // AMR 선행 배차 2대 — KPI 영향·개선 제안 트윈 검증(UPH 362 → 423 · kWh/개 −10%)으로 적용
    lightingKW: 16, hvacKW: 18, agentActive: true,
  },
  dark: {
    key: 'dark', label: '피지컬AI 자율공장', short: '자율',
    cycleMul: MODE_CYCLE_MUL.dark, cycleVar: 0.04, defectBase: 0.008, catchRate: 0.995, wearMul: 0.9,
    repairTime: 60, pmTime: 28, pmEnabled: true, pmThreshold: 55, alarmDelay: 0,
    vehicles: 4, vehicleKind: 'agv', vehicleSpeed: 2.6, batteryDrain: 0.22, vehicleCap: 16, chargeAt: 55,
    techs: 2, techKind: 'humanoid', techSpeed: 1.6,
    // 사람 대신: 휴머노이드(정비 2·부품 보충 2) + 사족보행 순찰 로봇 2
    helpers: 2, quadrupeds: 2, partsCap: 40, partsReorder: 14, scanPm: 12,
    drones: 3,   // 순찰 드론 — 시설 크기(순찰 주기)·인시던트 출동률로 산정 (drone.js DRONE_SIZING)
    reorderPoint: 14, shipBatch: 12, dispatchDelay: 0, releaseInterval: 8.3,
    agentArch: 'hybrid',   // 자율운영 에이전트 구조: 혼합형 다중 에이전트 (반사 계층 + 정비·품질·흐름 에이전트 + 메인 조정자, js/multiagent.js)
    releaseMargin: 0.94,   // 투입 간격 = 병목 사이클 × 0.94 — KPI 영향·개선 제안(투입 간격 단축) 적용: 2시간 × 시드 3 UPH 473 → 475 · WIP 그대로
    lightingKW: 6, hvacKW: 7, agentActive: true,   // 고효율 LED 구역 조명
  },
};

// 현장 이벤트 (피지컬AI 단계: 로봇 카메라 영상의 AI 추론으로 감지 → 자율 대응)
export const FIELD_EVENTS = {
  leak:      { label: '바닥 누유', cls: '누유', severity: 'alarm', response: 'clean', task: '누유 흡착·세척', radius: 1.3, prio: 2 },
  debris:    { label: '바닥 이물질', cls: '이물질', severity: 'warn', response: 'clean', task: '이물질 수거', radius: 1.0, prio: 2 },
  intrusion: { label: '안전구역 무단 진입', cls: '사람', severity: 'alarm', response: 'safety', task: '', radius: 2.2, prio: 1 },
  smoke:     { label: '연기 의심', cls: '연기', severity: 'alarm', response: 'inspect', task: '열화상 정밀 점검', radius: 1.8, prio: 1 },
};

// 정비실 도구 세트 — 정비원·정비 휴머노이드가 상황에 맞는 도구를 정비실에서 챙겨 출동하고, 처리 후 반납한다
// at: 정비실 안 보관 위치(정비실 기준 로컬 x, 앞쪽 픽업 z) — 공구 카트·작업대 / 청소 코너 / 소화기
// 정비 요청 종류 이름 (정비 배정·로그·셀 정보 창)
export const MAINT_KO = { repair: '긴급수리', pm: '예지정비', cal: '재보정', filter: '세척기 필터 교체' };
export const TOOL_KITS = {
  repair: { label: '수리 공구 세트', items: '공구함 · 토크렌치 · 멀티미터', vis: 'toolbox', at: -1.15 },
  pm:     { label: '예지정비 키트', items: '진동 분석기 · 그리스 건 · 교체 부품', vis: 'diag', at: 0.35 },
  filter: { label: '세척기 필터 키트', items: '백필터 카트리지 · 필터 렌치 · 폐액 용기', vis: 'diag', at: 0.35 },   // 적응가공 세척기 필터 교체 (js/washer.js)
  cal:    { label: '보정 키트', items: '다이얼 게이지 · 보정 지그', vis: 'diag', at: 0.35 },
  leak:   { label: '누유 처리 키트', items: '흡착재 키트 · 대걸레 · 버킷', vis: 'mop', at: 4.35 },
  debris: { label: '이물질 수거 도구', items: '빗자루 · 쓰레받기 · 수거함', vis: 'broom', at: 4.35 },
  smoke:  { label: '소화기', items: '분말 소화기', vis: 'extinguisher', at: -1.3 },   // 왼쪽 끝 충전 스테이션과 떨어지게
};
// 정비실은 왼쪽 확장동 AMR 스테이션 옆 (zonedefs.js TECH_ROOM) — 안쪽 배치는 정비실 로컬 좌표(lx: 긴 방향, lz: 안쪽 벽 쪽 +)로 정하고 techAt으로 월드로 바꾼다
// Zone마다 정비실이 하나씩 (zonedefs.js TECH_ROOMS) — 정비 인력·로봇은 자기 Zone 정비실(m.room)을 쓴다
const roomOf = (m) => m?.room ?? TECH_ROOM;
const roomPt = (lx, lz, name, R = TECH_ROOM) => ({ ...techAt(lx, lz, R), aisle: R.aisle, name });
export const toolSpot = (kit, R = TECH_ROOM) => roomPt(TOOL_KITS[kit].at, -1.35, `${R.label} ${TOOL_KITS[kit].label} 보관대`, R);
// 정비실 동선: 정비 휴머노이드 충전 스테이션은 정비실 양쪽 끝(서로 마주 봄), 도구 보관대는 안쪽 줄(lz −1.35)
// 정비실에 드나들 때는 가운데 통로(lx 1.3)를 지나고, 보관대는 안쪽 줄을 따라 옆으로 간다 — 충전 스테이션 앞을 지나지 않는다
export const roomDocks = (R = TECH_ROOM) => [{ ...techAt(-1.85, -2.5, R), heading: techHeading(Math.PI / 2, R) }, { ...techAt(4.45, -2.5, R), heading: techHeading(-Math.PI / 2, R) }];
const ROOM_IN_LZ = -1.35, ROOM_FRONT_LZ = -4.0;
// 가운데 통로는 일방통행 두 줄 — 들어가는 줄 · 나오는 줄 (드나드는 동료와 정면으로 마주치지 않게). 정비실 앞 통로(T)의 우측 통행 차로와 같은 쪽: 나갈 때(동쪽) 북쪽 줄, 들어올 때 남쪽 줄
const ROOM_IN_LX = 1.8, ROOM_OUT_LX = 0.8;
const inTechRoom = (m, R = roomOf(m)) => { const l = techLocal(m, R); return l.lz > -3.5 && l.lz < 0.4 && l.lx > -2.6 && l.lx < 5.2; };
const dockFront = (h) => ({ x: h.x + Math.sin(h.heading) * 1.1, z: h.z + Math.cos(h.heading) * 1.1 });
// 정비실 안에서 from → to: (스테이션이면 그 앞으로 나와) 가운데 통로 → 목적지 쪽 줄 → 목적지 (스테이션이면 그 앞에 선 뒤 들어감)
const roomWalk = (from, to, R = TECH_ROOM) => {
  const P = (lx, lz) => ({ go: roomPt(lx, lz, `${R.label} 안`, R), via: [] }), D = roomDocks(R);
  const fromDock = D.find((d) => Math.hypot(from.x - d.x, from.z - d.z) < 0.5), toDock = to.heading != null && D.find((d) => Math.hypot(to.x - d.x, to.z - d.z) < 0.05);
  const s0 = techLocal(fromDock ? dockFront(fromDock) : from, R), zt = techLocal(toDock || to, R).lz;
  const lx = zt > s0.lz ? ROOM_IN_LX : ROOM_OUT_LX;   // 안쪽(안쪽 벽 쪽)으로 가면 들어가는 줄, 바깥쪽으로 가면 나오는 줄
  return [...(fromDock ? [P(s0.lx, s0.lz)] : []), P(lx, s0.lz), P(lx, zt), ...(toDock ? [P(techLocal(dockFront(toDock), R).lx, zt)] : []), { go: to, via: [] }];
};
// 도구 챙기기 → (현장 작업) → 반납 단계
function toolSteps(sim, m, kit, inc) {
  const R = roomOf(m), spot = toolSpot(kit, R), door = roomPt(ROOM_IN_LX, ROOM_FRONT_LZ, `${R.label} 앞 (들어가는 줄)`, R), K = TOOL_KITS[kit];
  // 같은 보관대를 다른 사람이 쓰고 있거나 그리로 가는 중이면 들어가기 전 자리(충전 도크·정비실 앞)에서 기다린다 — 정비실 안쪽 줄에 서서 동료 길을 막지 않게
  const near = (o, p, r) => Math.hypot(o.x - p.x, o.z - p.z) < r;
  const free = () => !sim.movers.some((o) => o !== m && (o.kind === 'humanoid' || o.kind === 'human') && ((near(o, spot, 1.0) && !o.chgNow && !(o.idle && near(o, o.home, 0.3))) || (o.steps[0]?.go && near(o.steps[0].go, spot, 0.1))));   // 자기 충전 도크에 선 동료는 보관대를 쓰는 것이 아니다
  const wait = { until: free, task: `${K.label} 보관대 차례 대기` };
  const walkIn = inTechRoom(m) ? roomWalk(m, spot, R) : [{ go: door }, ...roomWalk(door, spot, R)];
  const exit = [{ go: roomPt(ROOM_OUT_LX, ROOM_IN_LZ, `${R.label} 안`, R), via: [] }, { go: roomPt(ROOM_OUT_LX, ROOM_FRONT_LZ, `${R.label} 앞 (나오는 줄)`, R), via: [] }];   // 보관대 → 나오는 줄 → 정비실 앞
  return {
    take: [...(inTechRoom(m) ? [wait] : [walkIn[0], wait]), ...walkIn.slice(inTechRoom(m) ? 0 : 1), { wait: 2, done: () => { m.tool = kit; if (inc) sim.orch.step(inc, 'exec', 'act', `${m.id} 정비실에서 ${K.label} 챙김 (${K.items})`); } }, ...exit],
    back: [{ go: door }, wait, ...roomWalk(door, spot, R), { wait: 1.5, done: () => { m.tool = null; } }],   // 차례 대기는 정비실 앞(들어가기 전)에서
    exit,
    home: (h) => (sim.techs.includes(m) ? roomWalk(spot, h, R) : [...exit, { go: h }]),   // 반납한 보관대에서 대기 자리(충전 도크)로 — 물류 휴머노이드는 자기 도크 진입 지점으로
  };
}

// 구분 적재장 적재 로봇: 사이클 3.2초(접근 → 집기 → 들어 올림 → 이동 → 내려놓기 → 복귀), 집는 순간 = 시작 후 1.05초 (factory.js 적재 로봇 키프레임과 같다)
export const SINK_PICK = { cycle: 3.2, grab: 1.05, enter: 1.3 };   // enter: 컨베이어 끝(입구)에서 가운데 정지 구간까지 AMR이 들어가는 시간

export const ST_LABEL = {
  ESTOP: '비상정지', PSTOP: '보호정지', CSTOP: '사이클정지', CHECK: '자가진단',
  IDLE: '대기', BUSY: '가동', STARVED: '자재대기', BLOCKED: '배출대기',
  DOWN: '고장', MAINT: '정비중', HOLD: '투입보류', FULL: '적재만재', OFF: '미사용', NOAMR: 'AMR대기', NOPARTS: '부품결품', REFILL: '부품보충중',
};

export const BELT_Y = 0.9;
export const PALLET_RAW = 20, RAW_CAP = 40, FG_CAP = 36;

// ── 바닥 동선(AGV/작업자) ─────────────────────────────
// F·B: 정밀조립Zone 앞뒤 통로 · FF·BB: 확장 Zone 바깥 시설 통로 (앞 = 물류존·입고 도크 쪽, 뒤 = 관제실·출하 도크·사족보행 스테이션) — zonedefs.js
// 다른 통로로 갈 때는 좌우 끝 세로 통로(LEFT·RIGHT)로 돌아가므로 유연생산·적응가공 Zone을 가로지르지 않는다
// T: 정비실 앞 짧은 통로 — 정비실 출입구(동쪽)에서 왼쪽 세로 통로(x −35.5)까지, 정비실 가운데 줄(z −6.4)을 따라 (zonedefs.js TECH_ROOM)
export const AISLE = { F: 9, B: -9, FF: fr(9), BB: bk(-9), T: techAt(1.3, 0).z };
// 사족보행 배터리 소모 (%/초): 보행 약 24분, 점검 중, 대기
const QUAD_DRAIN = { move: 0.07, scan: 0.03, idle: 0.004 };
// 배터리로 움직이는 로봇 — 상세 정보 창의 배터리 상태(잔량·충방전·예상 가동·충전 방식)에 쓴다 (%/초)
// AGV(자동 충전 패드 복귀)·사족보행(도킹 충전 스테이션)·드론(이착륙장 무선 충전)은 기존 운용 규칙, AMR·휴머노이드·AMMR은 기회 충전
export const BATTERY = {
  agv: { pack: '48V 리튬인산철 · 3.2kWh', charge: '물류 대기 자동 충전 패드 (기준 이하면 복귀)', low: 25 },
  carrier: { pack: '24V 리튬이온 · 1.2kWh', charge: '정차 위치 무선 충전 (대기열·투입 스테이션·셀 정차 중 기회 충전)', low: 25, move: 0.04, idle: 0.004, rate: 0.11 },
  humanoid: { pack: '72V 리튬이온 · 2.0kWh (교체식)', charge: '대기 구역 무선 충전 · 30% 이하면 배터리 팩 자동 교체 (40초)', low: 30, move: 0.012, work: 0.008, idle: 0.002, rate: 0.06, swap: 40 },
  quadruped: { pack: '58V 리튬이온 · 0.9kWh', charge: '사족보행 충전 스테이션 도킹 (30% 이하 복귀)', low: 30 },
  drone: { pack: '6S 리튬폴리머 · 0.2kWh', charge: '이착륙장 무선 충전 (22% 이하 귀환)', low: 25 },
  ammr: { pack: '48V 리튬이온 · 2.4kWh', charge: '셀 작업 위치 도킹 접점 (작업 중 충전)', low: 25, drive: 0.06, work: 0.015, rate: 0.032 },
};
const LEFT = -35.5, RIGHT = 30;   // 좌우 끝 세로 통로 — 왼쪽은 투입 스테이션 AMR 진입로와 충분히 떨어지게 · 오른쪽은 x 35에서 바닥 격자 5칸 왼쪽(x 30)으로 — 정밀조립 AMR 복귀로(x 26.2)와 3.8m
export const LOC = {
  // 물류존은 건물 왼쪽 확장동(x −51 ~ −38) 아래쪽, 정비실과 앞쪽 시설 통로(z 31) 사이에 있다 (receiving.js LOGI_DZ). 물류 선반은 왼쪽 벽 입고 지게차 통로와 로봇 통로(x −35.5) 사이에 남북으로 선
  // 통과형 선반(남쪽 절반 원자재 · 북쪽 절반 부품): 입고 지게차는 통로 쪽 서쪽 면에 넣고, AGV·휴머노이드는 동쪽 면에서 꺼낸다.
  // AGV는 앞쪽 시설 통로(FF, z 31)를 확장동까지 연장한 차로에서 곧장 북쪽으로 들어와 원자재 칸 앞에 선다 (정비실을 가로지르지 않는다)
  // 원자재 칸(e-axle 원자재 열) 가운데 — 선반 기둥(z 23.85 · 26.1) 사이 한가운데라 지게차가 선반을 보고 서도 포크(±0.42m)·마스트가 기둥에 닿지 않는다 (0.9면 기둥 0.2m 옆)
  WH: { x: -42.9, z: -0.05 + LOGI_DZ, aisle: 'FF', name: '자재창고' },   // 선반 동쪽 면(x −44.2)에서 1.3m — 지게차가 돌아설 때 뒤 카운터웨이트(차체 뒤 1.3m)가 선반 아래 빔에 닿지 않게
  WH_PARTS: { x: -43.5, z: -2.6 + LOGI_DZ, aisle: 'FF', name: '부품 랙' },
  WH_IN: { x: -48.0, z: 0.9 + LOGI_DZ, aisle: 'FF', name: '자재창고 입고' },        // 입고 지게차: 선반 서쪽 면 원자재 칸 (지게차 통로 안)
  WH_PARTS_IN: { x: -48.0, z: -4.1 + LOGI_DZ, aisle: 'FF', name: '부품 입고' },    // 입고 지게차: 선반 서쪽 면 부품 칸
  WH_LANE: -41.2,   // 부품 보충 휴머노이드의 선반 앞 진출입 세로 줄 (AGV 상차 자리 x −43.2를 비켜)
  WH_LANE_IN: -41.6, WH_LANE_OUT: -40.8,   // 일방통행 두 줄 — 선반으로 갈 때 서쪽 줄, 나올 때 동쪽 줄 (두 휴머노이드가 마주쳐 비켜서다 충전 도크 쪽으로 밀리지 않게)
  WH_TOP_Z: 17.0,   // 물류 휴머노이드 진출입 줄(WH_LANE_OUT)의 북쪽 끝 — 물류 대기 줄 맨 위(A-1) 도크 앞보다 북쪽, 여기서 앞 통로(z 9)로 곧게 나간다
  SRC: { x: -26, z: 4.2, aisle: 'F', name: '투입구' },
  SINK: { x: 29, z: 4.2, aisle: 'F', name: '완제품 적재장' },
  TECH: { ...techAt(-0.8, -3.0), aisle: TECH_ROOM.aisle, name: '정비실' },   // 왼쪽 확장동 AMR 스테이션 옆, 정밀조립Zone 뒤 통로(B)로 드나든다 (zonedefs.js TECH_ROOM)
  CTRL: { x: -13.5, z: bk(-10.7), aisle: 'BB', name: '관제실' },   // 중앙 관제 디스플레이(x −13.5) 가운데 앞 — 유연생산 AMR 스테이션 복귀 차로(z −34.9)보다 북쪽 (그 위에 서면 돌아오는 AMR 지그와 겹친다)
};
// AGV(레거시는 지게차) 충전 패드: 왼쪽 확장동 위쪽, 앞 통로(z 9) 바로 북쪽에 동서로 한 줄 — 자재창고(물류존)·투입구(AS/RS) 사이 가운데쯤
// post: 충전 기둥 z (통로 반대쪽)
// 지게차(레거시)는 4.4m 간격 · 기둥 0.2m 더 뒤: 충전 자리에서는 옆(+x)을 보고 서는데, 3.2m 간격이면 옆 자리 지게차 포크 끝(1.9m)이 내 자리 0.7m 앞까지 와서
// 들어오는 지게차가 막혀 비켜서기를 되풀이하다(교착) 기둥·옆 차와 겹친다 · 통로를 본 채 후진으로 들어와(Mover) +x로 돌 때 카운터웨이트가 기둥 모서리에 닿지 않게
export const chgLoc = (i, kind) => (kind === 'forklift' ? { x: -49.4 + i * 4.4, z: 5.4, post: 3.7, aisle: 'F', name: '충전소' } : { x: -49.4 + i * 3.2, z: 5.4, post: 3.9, aisle: 'F', name: '충전소' });
// 설비 앞면(로컬 +z) 기준 지점 → 동선 위치. 앞면이 향한 통로(F/B)를 쓴다.
export const localLoc = (def, lx, lz, name) => { const p = toWorld(def, lx, lz); return { ...p, aisle: p.z >= 0 ? 'F' : 'B', name }; };
// 설비 앞 작업 위치: 셀 앞 모서리(2.3m)와 통로 차로 사이, 지나가는 이동체와 겹치지 않는 거리
export const SVC_Z = 2.85;   // 셀 펜스 인터록 문(z 2.36) 앞 — 2.7이면 돌아설 때 팔 · 사족보행 몸통이 문에 닿는다
export const svcLoc = (st) => st.svc ?? localLoc(st.def, 0.9, SVC_Z, st.name);   // 확장 Zone 셀은 셀마다 정한 정비 자리 (buildZoneCells)
const svcFor = (st, kind) => (kind === 'filter' && st.svcWash ? st.svcWash : svcLoc(st));   // 세척기 필터 교체는 필터 유닛 앞
// 확장 Zone 투입구 부품 키트 버퍼 (피지컬AI): 가득 12 · 4개 이하이면 물류 휴머노이드가 확장 선반에서 8개씩 가져온다
export { ZONE_LABEL };
export const ZONE_KIT = { cap: 12, reorder: 4, carry: 8 };
// 지게차 포크: 차체 중심에서 앞으로 1.9m(포크 끝), 포크 폭 반 0.42m + 여유 — 차체·포크를 선분(뒤 0.8 ~ 앞 1.45m) + 반폭 0.55m로 본다
export const FORK = { reach: 1.9, half: 0.55, back: 0.8, front: 1.8 };   // front: 다른 이동체가 보는 차체·포크 선분 앞끝 — 포크 끝 모서리(1.9m · ±0.42m)까지 반폭 0.55m 안에 들도록 (1.45면 끝 모서리가 빠져 옆에서 걸어 들어온다)
// 미니로드 출고 컨베이어 상차: AGV는 롤러 이재로 자동 적재 (MINILOAD.xfer초), 유인 지게차는 포크로 떠서 싣는다 (4초)
const xferWait = (v) => (v.kind === 'agv' ? MINILOAD.xfer : 4);
export const KIT_PICK = { x: -43.4, z: 14.6, aisle: 'F' };   // 확장 선반 동쪽 면 부품 열 앞 (물류 휴머노이드 키트 피킹) — 북쪽 원재료 열 앞은 Zone 전용 AGV 상차 자리
// Zone 전용 AGV 원재료 상차 자리 (확장 선반 = 미니로드 ② 동쪽 면)
export const zoneRawPick = (key) => ({ x: -43.0, z: Math.min(xrackZ(`${key}:raw`), 13.0) });
// 미니로드 출고 자리 (동쪽 면 바닥 출고 이재 컨베이어) — 화면(factory.js)과 간섭 검사(tests/logistics.mjs)가 같이 쓴다
// end = 컨베이어 동쪽 끝 세계 x: AGV 자리는 차체 옆(차폭 1.1m의 서쪽 끝)까지 내밀어 롤러로 넘기고,
// 휴머노이드 피킹 자리는 선반 면에서 멈춘다 — 휴머노이드는 선반을 보고 서서 손을 뻗어 토트를 집으므로 몸·다리가 컨베이어에 닿지 않는다
const ML_FACE = WH_RACK.x + MINILOAD.half + 0.03;
// fork = 유인 지게차(레거시) 상차 자리: 컨베이어를 보고(서쪽) 서서 포크 끝이 컨베이어 끝 5cm 앞 — AGV 자리(컨베이어 끝 0.8m 옆)에 서면 떠날 때 제자리에서 도는 카운터웨이트가 컨베이어 끝·랙 기둥에 닿는다
const forkAt = (z, end) => ({ x: end + FORK.reach + 0.05, z });
export const MINILOAD_OUTS = {
  wh: [{ z: LOC.WH.z, end: LOC.WH.x - 0.8, pick: LOC.WH, fork: forkAt(LOC.WH.z, LOC.WH.x - 0.8), keys: ['raw'], agv: true },
    ...[0, 1, 2].map((i) => ({ z: LOC.WH_PARTS.z - i * 1.4, end: ML_FACE, pick: { x: LOC.WH_PARTS.x, z: LOC.WH_PARTS.z - i * 1.4 }, keys: ['parts'] }))],   // 부품 피킹: 휴머노이드마다 1.4m 간격 (h.pick)
  x: [...['flex', 'adapt'].map((z) => ({ z: zoneRawPick(z).z, end: -43.55, pick: zoneRawPick(z), fork: forkAt(zoneRawPick(z).z, -43.55), keys: [`${z}:raw`], agv: true })),
    { z: KIT_PICK.z, end: ML_FACE, pick: KIT_PICK, keys: ['flex:parts', 'adapt:parts'] }],
};
// 확장 Zone 자재 투입구 원재료 버퍼: 양쪽(제품별) 20칸씩 40 · 20 이하로 떨어지면 Zone 전용 AGV가 확장 선반에서 20개씩 실어 온다
export const ZONE_SRC = { cap: 40, load: 20 };
// 확장 Zone 셀(고장·정비 대상): 위치·건강도·정비 요청·수리 진행만 가진다 (셀 흐름은 zones.js). 정비 자리(svc)·순찰 점검 자리(scan)는 셀 줄에 따라
//  · A-1 유연생산: 북쪽 줄 → 뒤쪽 시설 통로(BB) 쪽, 가운데·남쪽 줄 → 서쪽 셀 사이 틈 (모두 뒤쪽 시설 통로에서 곧게 들어감)
//  · A-2 적응가공: 북쪽 줄 → 앞 통로(F) 쪽, 남쪽 줄 → 앞쪽 시설 통로(FF) 쪽, 가운데 줄 → Zone 가운데 쪽 셀 사이 틈 (앞 통로에서 들어감)
function buildZoneCells(sim) {
  // 정밀검사Zone 셀 (inspzone.js 흐름): 정비 자리는 셀의 가운데 AMR 차로 쪽 옆 — 북쪽 두 줄은 뒤쪽 시설 통로(BB)에서, 남쪽 줄은 앞 통로(F)에서 곧게 들어간다
  const insp = () => Object.entries(INSP_CELLS).map(([id, c]) => {
    const name = `정밀검사 ${c.label}`, svc = { x: c.x < 39.25 ? c.x + 2.7 : c.x - 2.7, z: c.z, aisle: c.z > -10 ? 'F' : 'BB', name };
    return {
      id: `QIS-${id}`, uid: `QIS-${id}`, zone: 'insp', cellId: id, name, x: c.x, z: c.z, def: { cycle: c.cycle, wear: 0.25 },
      health: 80 + sim.zrand() * 20, drift: 0, state: 'OK', request: null, repairRemaining: 0, repairTotal: 0, techOnSite: false, maintKind: null,
      c: { fails: 0, down: 0, maint: 0 }, busy: false, svc, scan: { x: svc.x, z: svc.z + 1.6, aisle: svc.aisle, name },
    };
  });
  const ext = EXTRA_ZONES.flatMap((Z) => Object.entries(Z.cells).map(([id, c]) => {
    const x = Z.origin.x + c.x, z = Z.origin.z + c.z, half = c.type === 'mill5' || c.type === 'turn' ? 4.3 : 2.3, row = c.z < -1 ? -1 : c.z > 1 ? 1 : 0;
    const svc = Z.key === 'flex'
      ? (row < 0 ? { x: x + (c.type === 'hem' ? 1.6 : 0.9), z: z - half - 0.7, aisle: 'BB' } : { x: x - 3.4, z, aisle: 'BB' })   // 헤밍은 프레스 기둥(x +1.06 ~ +1.2) 옆 — 0.9면 수리하는 팔꿈치가 기둥에 들어간다   // 가운데·남쪽 줄은 서쪽 셀 사이 틈으로 (뒤 통로 B·출하 쪽 혼잡 구간을 지나지 않는다)
      // 적응가공: 가공셀 머시닝센터는 Zone 안쪽(가운데 줄 쪽)에 있어 바깥 가장자리는 셀 판(2.3m) — 그 0.25m 밖에 선다 (가공 줄을 ±4.95로 벌려도 월드 자리는 그대로 — 북쪽 모니터링 순찰길 z 11.2 · A-2 AMR 복귀로 z 28.5와 떨어짐)
      // 가운데 줄(①소재 식별 · ⑥CMM)은 북쪽 — 셀 옆(동·서)은 AMR이 셀을 드나드는 길
      // ⑥CMM은 북쪽 측정실(z −3.6)·머시닝센터(z −3.2) 사이 틈 밖 z −4.4 (zones.js CMMC) · ①소재 식별셀은 스캔 부스(z −3.6)·격리 통(z −3.4) 밖 z −4.2 (MATC) · ③디버링셀은 남쪽 부스·세척기(z ~3.1) 밖
      : (row < 0 ? { x: x + 0.9, z: z - 2.55, aisle: 'F' } : row > 0 ? { x: x + 0.9, z: z + (c.type === 'deburr' ? 3.4 : 2.55), aisle: 'FF' } : { x, z: z - (c.type === 'cmm' ? 4.4 : c.type === 'matid' ? 4.2 : 2.9), aisle: 'F' });
    const name = `${Z.code} ${c.label}`;
    // 헤밍 프레스는 셀 판 뒤로 0.75m 나와(zones.js HEM) 정비 인력은 그 뒤에 선다 — 점검 자리(정비 자리 옆 1.6m)는 프레스 옆이라 그대로
    const back = Z.key === 'flex' && row < 0 && c.type === 'hem' ? 0.55 : 0;
    // 사족보행 점검 자리: 정비 자리에서 셀 모서리를 따라 1.6m — 정비 자리가 셀 옆(같은 줄)이면 z로, 앞뒤면 x로 (셀 판 안으로 들어가지 않게)
    const beside = Math.abs(svc.z - z) < 0.01;
    return {
      id: `${Z.uidp}-${id}`, uid: `${Z.uidp}-${id}`, zone: Z.key, cellId: id, name, x, z, def: { cycle: c.cycle, wear: 0.3 },
      health: 80 + sim.zrand() * 20, drift: 0, state: 'OK', request: null, repairRemaining: 0, repairTotal: 0, techOnSite: false, maintKind: null,
      c: { fails: 0, down: 0, maint: 0 }, busy: false,
      // 세척기가 딸린 셀(유압블록 디버링셀): 점검 자리는 세척기 캐빈(셀 오른쪽 바깥) 반대쪽 · 필터 교체는 세척기 동쪽 필터 유닛 앞 (zones.js buildWasher)
      svc: { ...svc, z: svc.z - back, name }, scan: beside ? { x: svc.x, z: svc.z + 1.6, aisle: svc.aisle, name } : { x: svc.x + (c.wash ? -1.6 : 1.6), z: svc.z, aisle: svc.aisle, name },
      ...(c.wash ? { svcWash: { x: x + 5.2, z: z + 2.1, aisle: svc.aisle, name: `${name} 세척기 필터 유닛` } } : {}),
    };
  }));
  return [...ext, ...insp()];   // 정밀검사 셀은 맨 뒤 (난수 순서 — 기존 Zone 셀 초기 건강도가 그대로)
}

// 통로(폭 2.6m)는 진행 방향별 차로로 나눈다 (+x 방향은 통로 중심 -0.7, -x 방향은 +0.7 / 세로 통로도 같은 방식)
// → 마주 오는 이동체끼리 정면으로 만나지 않고, AGV끼리도 0.3m 여유를 두고 엇갈린다
const LANE = 0.7;
const laneZ = (z, dir) => z + (dir >= 0 ? -LANE : LANE);
const laneX = (x, dir) => x + (dir >= 0 ? LANE : -LANE);
export function route(from, to, cur) {
  const fz = AISLE[from.aisle], tz = AISLE[to.aisle];
  const pts = [];
  if (cur && (Math.abs(cur.x - from.x) > 0.01 || Math.abs(cur.z - from.z) > 0.01)) pts.push({ x: from.x, z: from.z });
  if (from.aisle === to.aisle) {
    const z = laneZ(fz, Math.sign(to.x - from.x));
    pts.push({ x: from.x, z }, { x: to.x, z });
  } else {
    const viaL = Math.abs(from.x - LEFT) + Math.abs(to.x - LEFT);
    const viaR = Math.abs(from.x - RIGHT) + Math.abs(to.x - RIGHT);
    const sx = viaL <= viaR ? LEFT : RIGHT;
    const z1 = laneZ(fz, Math.sign(sx - from.x)), z2 = laneZ(tz, Math.sign(to.x - sx)), x = laneX(sx, Math.sign(tz - fz));
    pts.push({ x: from.x, z: z1 }, { x, z: z1 }, { x, z: z2 }, { x: to.x, z: z2 });
  }
  pts.push({ x: to.x, z: to.z });
  return pts;
}

// (x, z)가 통로 차로(가로) 위면 그 통로, 좌우 세로 통로 위면 가장 가까운 통로 — 아니면 null (Mover.rebase · 진입자 추적 사족보행이 일을 마칠 때)
function laneAisle(x, z) {
  const near = Object.entries(AISLE).filter(([k]) => k !== 'T').map(([k, az]) => ({ k, d: Math.min(Math.abs(z - (az - LANE)), Math.abs(z - (az + LANE)), Math.abs(z - az)), dz: Math.abs(z - az) }));
  const onLane = near.filter((a) => a.d < 0.35).sort((a, b) => a.d - b.d)[0];
  const onCol = [LEFT, RIGHT].some((cx) => Math.abs(x - (cx - LANE)) < 0.35 || Math.abs(x - (cx + LANE)) < 0.35 || Math.abs(x - cx) < 0.35);
  return (onLane ?? (onCol ? near.sort((p, q) => p.dz - q.dz)[0] : null))?.k ?? null;
}
const ESCORT_GAP = 4.0, WALK_V = 0.8, ESCORT_V = 2.5;   // 진입자 추적: 사족보행은 사람과 4m 이상 떨어져 따라간다 · 진입자 걸음 0.8m/s(두리번거리며) · 사족보행 접근 · 따라잡기 2.5m/s

// 이동체 크기(반지름, m) — 충돌 판정용
const RADIUS = { dock: 0.5, agv: 0.8, forklift: 1.0, carrier: 0.8, zoneamr: 0.8, robot: 0.6, quadruped: 0.55, humanoid: 0.35, human: 0.35, worker: 0.35 };
export const moverRadius = (m) => RADIUS[m.kind] ?? 0.5;
// 차체 폭(m) — 진로 안에 있는지(옆으로 비껴 지나갈 수 있는지) 판정용
const WIDTH = { dock: 0.95, agv: 1.1, forklift: 1.2, carrier: 0.95, zoneamr: 0.95, robot: 0.9, quadruped: 0.5, humanoid: 0.6, human: 0.6, worker: 0.6 };
export const moverWidth = (m) => WIDTH[m.kind] ?? 0.8;

// 이동체(AGV·지게차·정비 인력/로봇·작업자) — 단계(step) 목록을 순서대로 실행
export class Mover {
  constructor(id, kind, loc, speed) {
    this.id = id; this.kind = kind; this.loc = loc; this.home = loc;
    this.x = loc.x; this.z = loc.z; this.heading = Math.PI; this.speed = speed;
    this.steps = []; this.path = null; this.task = null; this.moving = false;
    this.battery = 100; this.charging = false; this.load = null; this.dist = 0;
    this.sense = null; this.prio = 0; this.blockedOn = null; this.blockT = 0; this.detourPts = 0;
  }
  // 진행 방향 앞에 다른 이동체가 있으면 멈춘다(true).
  // · 서로 막은 경우(좁은 진입로에서 마주침): 우선순위가 낮은 쪽이 옆으로 비켜선다
  // · 앞 이동체가 할 일 없이 서 있고 내 목적지가 아니면: 옆으로 돌아간다
  // · 그 밖(같은 방향 대기열, 작업 중인 이동체)은 기다린다
  yieldTo(dir, dt) {
    // 비켜선 자리에서 대기: 길을 비켜 준 상대가 지나갈 때까지(최대 2.5초, 상대가 2m 넘게 멀어지거나 멈추면 끝) 서 있는다 — 비켜섰다 곧바로 다시 막는 반복(라이브락) 방지
    if (this.holdFor) {
      this.holdT = (this.holdT ?? 0) + dt; const h = this.holdFor;
      if (this.holdT < 2.5 && h.moving && Math.hypot(h.x - this.x, h.z - this.z) < 2.0 + moverRadius(h)) { this.blockedOn = null; return true; }
      this.holdFor = null; this.holdT = 0;
    }
    // 교통 관제 우선 통행권: 10초 넘게 막히거나 비켜서기를 30번 넘게 되풀이하면(교착·라이브락) 4초 동안 우선 통행 — 다른 이동체가 기다린다
    if (this.passT > 0) {   // 우선 통행 중에도 지게차 차체·포크 자리에는 들어가지 않는다 (포크 간섭 방지)
      const b = this.sense?.(this, dir);
      if (b && (b.kind === 'forklift' || this.kind === 'forklift')) { this.blockedOn = b; return true; }
      this.blockedOn = null; return false;
    }
    if (this.blockT > 10 || this.detourPts > 30) {
      this.passT = 4; this.blockT = 0; this.detourPts = 0; this.passes = (this.passes ?? 0) + 1;
      if (this.path?.length) { const keep = this.path.filter((p) => !p.detour); this.path = keep.length ? keep : this.path.slice(-1); }   // 쌓인 우회점만 버리고 원래 길(통로·도크 앞)은 그대로 — 목적지로 대각선 직진하지 않는다
      // 다음 점까지 곧게 가면 휴머노이드 충전 도크를 지나면 꺾는 점(ㄱ자) 하나를 넣어 도크를 비켜 간다
      const p0 = this.path?.[0];
      if (p0 && this.segDock?.(this, p0, this)) for (const c of [{ x: p0.x, z: this.z }, { x: this.x, z: p0.z }]) if (!this.segDock(this, c, this) && !this.segDock(c, p0, this)) { this.path.unshift(c); break; }
      return false;
    }
    const b = this.sense?.(this, dir);
    if (!b) { this.blockedOn = null; this.blockT = 0; return false; }
    this.blockedOn = b; this.blockT += dt;
    const off = moverRadius(this) + moverRadius(b) + 0.35;
    const cross = dir.x * (b.z - this.z) - dir.z * (b.x - this.x);
    const sgn = cross > 0 ? 1 : -1;   // 상대가 있는 쪽의 반대편
    const sd = { x: -dir.z * sgn, z: dir.x * sgn };
    // 비켜서기·돌아가기 점이 충전 도크 위면 반대쪽으로, 양쪽 다 막히면 그 자리에서 기다린다 (도크 뒤로 밀려 들어가 갇히지 않게)
    // 점만이 아니라 지금 자리 → 비켜설 점들을 잇는 길도 0.3m 간격으로 본다 (점은 도크 밖이어도 가는 길에 도크를 가로지를 수 있다)
    const onDock = (pts) => { let a = { x: this.x, z: this.z }; for (const p of pts) { const L = Math.hypot(p.x - a.x, p.z - a.z), n = Math.max(1, Math.ceil(L / 0.3)); for (let i = 1; i <= n; i++) if (this.dockAt({ x: a.x + (p.x - a.x) * i / n, z: a.z + (p.z - a.z) * i / n }, this)) return true; a = p; } return false; };
    const step = (pts) => {
      // 비켜설 점이 설비 위(보행 지도)면 반대쪽으로, 양쪽 다 설비면 그 자리에서 기다린다 — 옆으로 비켜서다 가공기 · 선반 안으로 들어가지 않게
      const W = this.wm?.(), near3 = (q) => (this.others?.() ?? []).some((o) => o !== this && o !== b && Math.hypot(o.x - q.x, o.z - q.z) < moverRadius(o) + moverRadius(this) + 0.1);   // 비켜설 자리에 다른 이동체가 있다
      const inFac = (L) => !!W && (L.some((q) => !W.free(q.x, q.z) || near3(q)) || [{ x: this.x, z: this.z }, ...L].some((q, i, A) => i > 0 && W.crossing(A[i - 1], q, i === 1 ? 0.3 : 0.05, 0.05) > 0.14));
      const mirror = (L) => L.map((p) => { const vx = p.x - this.x, vz = p.z - this.z, a = vx * dir.x + vz * dir.z; return { ...p, x: this.x + 2 * a * dir.x - vx, z: this.z + 2 * a * dir.z - vz }; });
      if (inFac(pts)) { const flip = mirror(pts); if (inFac(flip) || (this.dockAt && onDock(flip))) return true; pts = flip; }
      if (this.dockAt && onDock(pts)) {
        const flip = mirror(pts);
        if (onDock(flip) || inFac(flip)) return true;
        pts = flip;
      }
      // 비켜선 뒤 원래 길(다음 점)로 돌아가는 직선이 남의 충전 도크를 지나면 꺾는 점(ㄱ자) 하나를 더 넣어 도크를 비켜 간다
      const last = pts[pts.length - 1], next = this.path[0];
      if (next && this.segDock?.(last, next, this)) { const c = [{ x: next.x, z: last.z }, { x: last.x, z: next.z }].find((c) => !this.segDock(last, c, this) && !this.segDock(c, next, this)); if (c) pts = [...pts, c]; }
      this.path.unshift(...pts.map((p) => ({ ...p, detour: true }))); this.detourPts += pts.length; this.blockT = 0; return false;
    };
    // 진로 이벤트로 멈춰 기다리는 상대는 비켜서지 않으므로 마주침·교차 양보를 기다리지 않고 아래의 정지 장애물 처리(돌아가기·목적지 옆 정지)로 넘긴다
    if (b.blockedOn === this && !b.hzWait) {
      const bd = b.wantDir ?? { x: Math.sin(b.heading), z: Math.cos(b.heading) };
      if (dir.x * bd.x + dir.z * bd.z < -0.7) {
        // 정면으로 마주침(좁은 진입로): 우선순위가 낮은 쪽이 옆으로 비켜선다
        if (this.prio < b.prio && this.blockT > 0.3) return step([{ x: this.x + sd.x * off, z: this.z + sd.z * off, hold: b }]);   // 비켜선 자리에서 상대가 지나갈 때까지 기다린다
        return true;
      }
      // 교차로에서 서로 막음: 우선순위가 낮은 쪽이 들어온 길로 조금 물러나(이미 지나온 빈 공간) 길을 터 준다
      if (this.prio < b.prio && this.blockT > 0.3) return step([{ x: this.x - dir.x * off * 0.7, z: this.z - dir.z * off * 0.7 }]);
      return true;
    }
    const end = this.path[this.path.length - 1];
    const atDest = Math.hypot(b.x - end.x, b.z - end.z) < moverRadius(this) + moverRadius(b) + 0.4;
    // 할 일 없이 내 목적지를 막고 있으면 자기 자리(홈)로 비켜 달라고 한다
    if (b.idle && atDest && this.blockT > 0.8 && b.kind !== 'carrier' && b.home && Math.hypot(b.x - b.home.x, b.z - b.home.z) > 0.5) {
      b.setTask('자리 비켜주기', [{ go: b.home }]);
      return true;
    }
    // 할 일 없이 섰거나, 제자리에서 일하는 중(점검·대기·작업 — 이동 단계가 아님)인 상대가 내 목적지가 아닌 길을 막으면 1.5초 뒤 옆으로 돌아간다
    // 우선순위가 낮은 상대가 멈춰 선 이동체(진로 이벤트 대기·할 일 없음)와 나 사이에 끼어 비켜서지 못하면 3초 뒤 내가 돌아간다
    const pinned = b.prio < this.prio && b.blockedOn && b.blockedOn !== this && (b.blockedOn.hzWait || b.blockedOn.idle) && this.blockT > 3;
    const parked = b.idle || (!b.moving && !b.steps[0]?.go) || !!b.hzWait || pinned;   // 진로 이벤트로 멈춰 기다리는 이동체도 정지 장애물로 보고 돌아간다
    // 내 목적지에서 다른 이동체가 일하고 있으면(같은 현장에 함께 출동 등) 그 바로 옆에서 멈춘 것으로 본다
    if (parked && atDest && !b.idle && Math.hypot(this.x - end.x, this.z - end.z) < moverRadius(this) + moverRadius(b) + 0.9) { this.path = [{ x: this.x, z: this.z }]; this.blockedOn = null; this.blockT = 0; return false; }
    if (parked && !atDest && this.blockT > 1.5) {
      const ahead = Math.hypot(b.x - this.x, b.z - this.z) + moverRadius(b) + moverRadius(this) + 0.3;
      return step([{ x: this.x + sd.x * off, z: this.z + sd.z * off }, { x: this.x + sd.x * off + dir.x * ahead, z: this.z + sd.z * off + dir.z * ahead }]);
    }
    // 순환 대기(A→B→C→A, 4대까지): 고리 안에서 우선순위가 가장 낮은 이동체가 2초 뒤 옆으로 비켜서서 기다린다
    { const ring = [this]; let c = b; while (c && ring.length < 5 && !ring.includes(c)) { ring.push(c); c = c.blockedOn; }
      if (c === this && ring.length >= 3 && this.blockT > 2 && ring.every((r) => r === this || r.prio > this.prio)) return step([{ x: this.x + sd.x * off, z: this.z + sd.z * off, hold: b }]); }
    // 12초 넘게 풀리지 않으면 세 대 이상이 서로 기다리는 순환 대기로 보고, 우선순위가 낮은 쪽이 옆으로 비켜선다
    if (this.blockT > 12 && this.prio < b.prio) return step([{ x: this.x + sd.x * off, z: this.z + sd.z * off, hold: b }]);
    return true;
  }
  get idle() { return this.steps.length === 0; }
  // 보행 지도로 다음 점 p까지의 길을 본다 — 설비 몸통을 0.4m 넘게 지나면 돌아가는 점들을 돌려준다 (없거나 길을 못 찾으면 null)
  // soft 단계(현장 이벤트 처리 자리 · 소화 대기 자리처럼 그때그때 정한 자리)의 도착점이 설비에 붙어 있으면 가까운 빈 자리로 옮긴다
  walkFix(p, st) {
    const W = this.wm?.(); if (!W) return null;
    // 다른 이동체가 서 있는 자리(같은 현장에 함께 출동한 동료 등)도 비켜 선다
    const taken = (x, z) => (this.others?.() ?? []).some((o) => o !== this && !o.moving && Math.hypot(o.x - x, o.z - z) < moverRadius(o) + moverRadius(this) + 0.25);
    if (st.soft && this.path.length === 1 && (!W.roomy(p.x, p.z) || taken(p.x, p.z))) {
      const q = W.nearest(p, 3.5, (x, z) => W.roomy(x, z) && !taken(x, z));
      if (q) { p.x = q.x; p.z = q.z; st.go = { ...st.go, x: q.x, z: q.z }; }
    }
    // 설비에 붙은 자리(정비 자리 · 도크 · 선반 앞)에서 나오거나 그런 자리로 들어가는 끝 1.2m는 보지 않는다 — 빈 곳에서 빈 곳으로 가는 구간은 끝 0.4m만 뺀다
    const here = { x: this.x, z: this.z }, last = this.path.length === 1;
    const wide = this.kind === 'quadruped';   // 사족보행은 몸이 길어 더 넓게 본다
    if (W.crossing(here, p, W.tight(here.x, here.z) ? 1.2 : 0.4, last || W.tight(p.x, p.z) ? 1.2 : 0.4, wide ? 0.5 : 0.3) < 0.3) return null;
    const alt = (wide ? W.plan(here, p, true) : null) ?? W.plan(here, p); if (!alt) return null;
    if (alt.length && Math.hypot(alt[alt.length - 1].x - p.x, alt[alt.length - 1].z - p.z) < 0.35) alt.pop();
    this.walkFixes = (this.walkFixes ?? 0) + 1;
    return alt.map((q) => ({ x: q.x, z: q.z, wm: true, ...(p.detour ? { detour: true } : {}) }));
  }
  setTask(name, steps) { if (this.kind === 'quadruped') this.rebase(); this.task = name; this.steps = steps; this.path = null; this.detourPts = 0; }   // 이동 중 재지시되면 새 경로로
  // 사족보행이 이동 중에 새 일을 받으면(순찰 중 인시던트 출동 등) 마지막 도착지(loc)는 한참 뒤 — 그대로 두면 route()가 그 자리(대개 충전 스테이션)로
  // 곧게 되돌아가 셀 · 충전 도크를 가로지른다. 지금 통로 차로(가로) 또는 좌우 세로 통로 위에 있으면 지금 자리를 출발점으로 바꾼다 (차로 밖이면 그대로 — 온 길로 되돌아감)
  rebase() {
    if (!this.path || !this.loc || Math.hypot(this.x - this.loc.x, this.z - this.loc.z) < 1) return;
    const a = laneAisle(this.x, this.z);
    if (a) this.loc = { x: this.x, z: this.z, aisle: a, name: `${this.task ?? '이동'} 중` };
  }
  update(dt) {
    this.moving = false; this.charging = false;
    if (this.passT > 0 && !this.instant) this.passT -= dt;
    const st = this.steps[0];
    if (!st || !st.go) this.wantDir = null;
    if (!st) {
      this.task = null;
      // 할 일 없이 선 지게차는 통로 반대쪽(벽 쪽)을 보고 주차한다 — 포크가 통로·순찰로로 나오지 않게 (입고 지게차는 정해진 주차 방향)
      // 충전소에서는 옆(+x)을 보고 선다 — 앞뒤(+z 충전 기둥 · −z 순찰로)로 포크가 나오지 않게
      if (this.kind === 'forklift' && !this.receiver && this.loc?.aisle && AISLE[this.loc.aisle] != null) this.heading = this.loc.name === '충전소' ? Math.PI / 2 : this.loc.z > AISLE[this.loc.aisle] ? 0 : Math.PI;
      return;
    }
    if (!st.go && this.hazardOut?.(this)) return this.update(dt);   // 서서 일하던 자리에 현장 이벤트가 나면 반경 밖으로 비켜섰다가 해결 뒤 돌아와 이어 한다
    if (st.go) {
      if (!this.path) {
        this.path = st.via ? [...st.via, st.go].map((p) => ({ x: p.x, z: p.z })) : route(this.loc, st.go, this);
        // 직선 이동(via: [])이 충전 도크를 가로지르면(하던 일을 다른 자리에서 이어 갈 때 등) 정비실 앞으로 돌아가는 길로 다시 잡는다
        if (st.via && !st.via.length && ((l) => Math.abs(l.lx - 1.2) < 5 && l.lz > -6 && l.lz < 1.5)(techLocal(st.go, roomOf(this))) && this.dockHit?.(this, st.go)) this.path = roomWalk(this, st.go, roomOf(this)).map((x) => ({ x: x.go.x, z: x.go.z }));
        // 충전 도크가 있는 휴머노이드: 도크에서 나갈 때는 보는 방향(앞)으로 1.1m 걸어 나온 뒤, 돌아올 때는 도크 앞 1.1m 지점에 선 뒤 곧게 들어간다 — 도크 기둥·옆 도크를 지나가지 않는다
        // crossX(물류 대기존 옆 전용 세로 길): 앞뒤(F·B) 통로 쪽 일은 도크 앞에서 바로 이 길로 오간다 (정비실을 돌아 앞쪽 시설 통로·AGV 세로 통로로 가지 않는다)
        const H = this.home;
        if (this.kind === 'humanoid' && H?.heading != null) {
          const front = { x: H.x + Math.sin(H.heading) * 1.1, z: H.z + Math.cos(H.heading) * 1.1 };
          const atHome = Math.hypot(this.x - H.x, this.z - H.z) < 0.5, toHome = Math.hypot(st.go.x - H.x, st.go.z - H.z) < 0.05;
          // crossZ(물류 휴머노이드): 도크 앞에서 곧게 물류존 북쪽 끝 줄(crossZ)까지 간 뒤 옆 길로 — 옆 동료의 충전 도크 앞을 지나지 않는다
          const side = { x: H.crossX, z: H.crossZ ?? front.z }, mid = H.crossZ != null ? [{ x: front.x, z: H.crossZ }] : [];
          // laneZ(물류 대기 줄 휴머노이드): 옆 길(crossX)을 따라 북쪽 끝(laneZ)까지 오간 뒤 통로로 — 다른 도크 묶음을 가로지르지 않는다
          const lane = H.laneZ != null ? { x: H.crossX, z: H.laneZ } : side;
          // backZ: 돌아올 때 옆 길에서 도크 앞으로 꺾어 들어오는 줄 — 도크 앞 줄로 나가는 동료와 마주치지 않게 한 줄 북쪽으로 온 뒤 도크 앞에 선다
          const back = H.backZ != null ? [{ x: H.crossX, z: H.backZ }, { x: front.x, z: H.backZ }] : [side];
          // 정비실 앞 통로(T)를 오가는 일(도구 챙기기·반납)은 앞쪽 통로(F) 쪽 일처럼 옆 길 → 앞쪽 통로 → 왼쪽 세로 통로로 간다
          const sideAisle = (a) => (a === 'T' ? 'F' : a), viaSide = (a) => a === 'B' || a === 'F' || a === 'T';
          if (atHome && !toHome) {
            if (H.crossX != null && !st.via && viaSide(st.go.aisle)) this.path = [{ ...front }, ...mid, side, ...(lane !== side ? [lane] : []), ...route({ ...lane, aisle: sideAisle(st.go.aisle) }, st.go)];
            else this.path.unshift({ ...front });
          } else if (toHome && !atHome) {
            if (H.crossX != null && !st.via && viaSide(this.loc?.aisle)) this.path = [...route(this.loc, { ...lane, aisle: sideAisle(this.loc.aisle), name: `${H.name} 옆 통로` }, this), ...(lane !== side || H.backZ != null ? back : []), ...mid, { ...front }, { x: H.x, z: H.z }];
            else this.path.splice(this.path.length - 1, 0, { ...front });
          }
        }
        // 지게차 충전소: 앞(포크)을 충전 기둥 쪽으로 둔 채 들어가면 포크가 기둥을 뚫는다 — 충전소 쪽 차로(통로 남쪽 줄)에서 통로를 보고 돌아선 뒤 후진으로 들어간다
        // (먼 쪽 차로에서 돌면 포크 끝이 통로 건너 확장 선반 끝에 닿는다)
        if (this.kind === 'forklift' && st.go.name === '충전소' && !st.via && this.path.length >= 2) {
          const last = this.path[this.path.length - 1], prev = this.path[this.path.length - 2], az = AISLE[st.go.aisle], zt = last.z < az ? az - LANE : az + LANE;
          if (Math.abs(prev.x - last.x) < 0.01 && Math.abs(prev.z - zt) > 0.01) this.path.splice(this.path.length - 1, 0, { x: last.x, z: zt });
          last.rev = true;
        }
      }
      if (this.hazard?.(this, st)) { this.wantDir = null; return; }   // 진로 위 현장 이벤트: 우회하거나 해결될 때까지 정지 대기 (sim.moverHazard)
      let rem = this.speed * dt, checked = false;
      while (rem > 0 && this.path.length) {
        const p = this.path[0];
        // 보행 지도(js/walkmap.js): 다음 점까지 곧게 가면 설비를 가로지르는 구간은 설비를 돌아가는 점들을 앞에 넣는다 (점마다 한 번만 본다)
        if (this.wm && p !== this._wp) { this._wp = p; const alt = p.wm ? null : this.walkFix(p, st); if (alt?.length) { this.path.unshift(...alt); continue; } }
        const dx = p.x - this.x, dz = p.z - this.z, d = Math.hypot(dx, dz);
        if (d < 1e-4) { this.path.shift(); continue; }
        if (!checked) { checked = true; this.wantDir = { x: dx / d, z: dz / d }; if (this.yieldTo(this.wantDir, dt)) break; if (this.path[0] !== p) continue; }
        if (p.rev) this.heading = Math.atan2(-dx, -dz);   // 점 rev: 그 점까지 후진 (가는 방향의 반대를 본다 — 충전소 후진 진입)
        else if (!st.rev) this.heading = Math.atan2(dx, dz);   // rev: 후진 — 차체 방향을 그대로 두고 뒤로 (지게차가 포크를 적재함에서 반듯이 빼낼 때)
        if (d <= rem) { this.x = p.x; this.z = p.z; rem -= d; this.dist += d; this.path.shift(); if (this.detourPts > 0) this.detourPts--; if (this.kind === 'forklift') checked = false; if (p.hold) { this.holdFor = p.hold; this.holdT = 0; break; } }   // 지게차: 꺾기 전에 새 방향으로 다시 감지 (포크가 옆으로 휩쓸지 않게)
        else { this.x += (dx / d) * rem; this.z += (dz / d) * rem; this.dist += rem; rem = 0; }
        this.moving = true;
      }
      if (!this.path.length) { this.path = null; this.loc = st.go; this.steps.shift(); this.detourPts = 0; }
    } else if ('wait' in st) {
      if (st.face != null) this.heading = st.face;   // 서서 하는 일의 방향 (지게차 상차: 컨베이어 쪽)
      st.wait -= dt;
      if (st.wait <= 0) { st.done?.(); this.steps.shift(); }
    } else if (st.until) {
      if (st.face != null) this.heading = st.face;
      if (st.task && this.task !== st.task) { st.prev = this.task; this.task = st.task; }   // 기다리는 동안 작업 표시를 바꾼다
      if (st.until()) { if (st.prev) this.task = st.prev; this.steps.shift(); if (this.steps.length && (this.instant = (this.instant ?? 0) + 1) < 8) return this.update(dt); }   // 시간이 안 드는 단계는 같은 틱에 이어서
    } else if (st.do) {
      st.do(); this.steps.shift();
      if (this.steps.length && (this.instant = (this.instant ?? 0) + 1) < 8) return this.update(dt);
    } else if (st.charge) {
      this.charging = true;
      this.battery = Math.min(100, this.battery + dt * (this.chargeRate ?? 1.6));
      if (this.battery >= 99.5) this.steps.shift();
    }
    this.instant = 0;
  }
}

function gauss(rand) {
  return Math.sqrt(-2 * Math.log(rand() + 1e-9)) * Math.cos(2 * Math.PI * rand());
}

export class Simulation {
  constructor(modeKey = 'smart', seed = 12345, opts = {}) {
    const m = (this.mode = { ...MODES[modeKey] });   // 시뮬레이션마다 복사 — AIOS가 운영 정책 값을 바꿔도 다른 시뮬레이션에 번지지 않게
    this.twin = !!opts.twin;                          // AIOS 트윈 검증용 시뮬레이션
    this.seed = seed;                                 // 확장 Zone·정밀검사 화면 흐름도 같은 시드에서 난수를 만든다 (zones.js · inspzone.js)
    this.rand = mulberry32(seed);
    this.evRand = mulberry32((seed * 104729 + 41) >>> 0);   // 사용자가 넣는 현장 이벤트의 종류·자리 (생산 흐름 난수와 따로)
    this.zrand = mulberry32((seed * 7919 + 17) >>> 0);   // 확장 Zone 셀 고장·마모 (정밀조립Zone 난수 흐름과 따로)
    this.quiet = !!opts.quiet;
    this.time = 0;
    this.nextItemId = 1;
    this.logs = []; this.logSeq = 0; this.events = [];
    this.stats = { released: 0, good: 0, escaped: 0, rejected: 0, failures: 0, pm: 0, cal: 0, energy: 0, shipped: 0, wipInt: 0, supplyTrips: 0, goodBy: {} };
    this.history = []; this.lastHist = -999;
    this.rawStock = 24; this.inboundRaw = 0; this.fgStock = 0; this.safetyStock = 10;
    // 물류존 창고 재고 — 입고 트럭이 채우고 AGV(원자재 → 자재 투입)·휴머노이드(부품 → 셀)가 꺼내 쓴다
    this.partsTracked = !!m.partsCap; this.whRaw = 200; this.whParts = this.partsTracked ? 1200 : 0;
    // 확장 선반: A-1 유연생산 · A-2 적응가공 자재 (원재료 · 부품 키트) — 시작은 선반 3칸 중 2칸 반, Zone 투입 때 꺼낸다 (takeZoneStock)
    this.whZone = Object.fromEntries(Object.entries(XWH).map(([k, Z]) => [k, { raw: Math.round(Z.raw.pallet * 2.5), parts: Math.round(Z.parts.pallet * 2.5) }]));
    this.zoneStarved = {};
    this.supplyDisruptedUntil = 0;
    this.releaseTimer = 0; this.releaseHold = false; this.releaseInterval = m.releaseInterval;
    this.powerKW = 0;
    this.requests = [];
    this.orch = new Orchestrator(this); this.cmd = new CommandCenter(this);
    this.impact = new ImpactTracker(this);   // 이벤트·문제 → UPH·OEE·WIP·POWER 영향 분석 · 개선 제안 · 의사결정 지원 (impact.js)   // 공장 오케스트레이터 (인시던트 보고·판단·명령)

    this.line = opts.line ?? DEFAULT_LINE;
    const defs = buildStationDefs(this.line, modeKey);
    // OEE 기준 사이클: 설계상 최고 속도(병목 실효 사이클의 90%)
    this.idealCycle = 0.9 * Math.max(...defs.filter((d) => d.cycle).map((d) => d.cycle * (d.share ?? 1)));
    this.stations = defs.map((d, i) => ({
      def: d, idx: i, id: d.id, type: d.type, x: d.x, z: d.z ?? 0, rot: d.rot ?? 0,
      name: d.name,
      state: 'IDLE', item: null, progress: 0, cycleTime: 0, done: false, itemT: 0,
      health: 55 + this.rand() * 45, drift: this.rand() * 0.2,
      speedMul: 1, powerSave: false, starvedFor: 0, ema: 0,
      repairRemaining: 0, repairTotal: 0, techOnSite: false, request: null, maintKind: null,
      c: { processed: 0, busy: 0, down: 0, maint: 0, starved: 0, blocked: 0, defects: 0, fails: 0 },
    }));
    this.processing = this.stations.filter((s) => s.def.cycle);
    this.zone = isZone(this.line);
    // 레거시·자동화 공장은 셀 사이를 고정 컨베이어로 잇고(레거시는 작업자 · 자동화는 셀 로봇이 작업), 피지컬AI 자율공장만 AMR이 대상물을 싣고 다닌다
    this.useAMR = this.zone && modeKey === 'dark';
    // 입구 → 셀 중앙 진입 시간 (표시·텔레메트리용): AMR은 라인 주행 속도 그대로, 컨베이어는 0.5초
    this.entryTime = this.useAMR ? 2 / ZONE_AMR.lineSpeed : 0.5;
    this.standby = []; this.idleLinks = [];
    // 설비 연결: 직렬 라인은 앞뒤로, 정밀조립Zone은 분기(부품분류 → 제품별 라인)·합류(→ 포장) 그래프
    // st.ins: 들어오는 연결들, st.outs[제품]: 제품별 나가는 연결 (공통이면 '*')
    this.conveyors = [];
    for (const st of this.stations) { st.ins = []; st.outs = {}; }
    const byId = new Map(this.stations.map((st) => [st.id, st]));
    lineEdges(this.line).forEach(([fa, fb, prod], i) => {
      const a = byId.get(fa), b = byId.get(fb);
      const c = { idx: i, from: a, to: b, product: prod, path: linkPath(this.line, a.def, b.def), items: [], speed: this.useAMR ? ZONE_AMR.lineSpeed : 1.1, spacing: this.useAMR ? ZONE_AMR.spacing : 1.3 };
      c.len = pathLength(c.path);
      a.outs[prod ?? '*'] = c; b.ins.push(c);
      a.out ??= c; b.in ??= c;
      this.conveyors.push(c);
    });
    // 혼류 투입 순서 (평준화): 비율 대비 누적 투입이 가장 뒤처진 제품을 먼저 투입
    this.mix = this.zone ? (ZONE_MIXES[this.line.mix] ?? ZONE_MIXES['1:1']).w : null;
    this.releasedBy = { doortrim: 0, eaxle: 0 }; this.mixBase = { doortrim: 0, eaxle: 0 };
    this.fgBy = { doortrim: 0, eaxle: 0 };
    this.zoneFg = Object.fromEntries(EXTRA_ZONES.flatMap((Z) => Object.keys(Z.pack?.pallets ?? {}).map((k) => [k, 0])));   // 확장 Zone 포장·구분 적재 팔레트 재고 (zones.js가 쌓고 출하 지게차가 실어 간다)

    // 투입·적재 도크는 레이아웃에 따라 달라진다 (U자형이면 적재는 뒤쪽 통로)
    // 적재장 상차 위치: Zone 구분 적재장은 제품 구역(앞쪽 적재 팔레트)과 겹치지 않게 조금 더 앞에서 싣는다
    // 투입구 AGV 하역: 정밀조립은 투입 로봇셀 남쪽 자재 줄(끝 z 3.9) 앞 4.5m
    this.loc = { ...LOC, SRC: localLoc(this.stations[0].def, 0, isZone(this.line) ? 4.5 : 4.2, '투입구'), SINK: localLoc(this.stations[this.stations.length - 1].def, 0, isZone(this.line) ? 5.4 : 4.2, '완제품 적재장') };
    // 출하 지게차 상차 위치: 구분 적재장 앞쪽(도어트림 구역)·뒤쪽(e-axle 구역)
    const sinkDef = this.stations[this.stations.length - 1].def;
    // 구분 적재장 팔레트(4열 × 2줄, z ±1.85 ~ ±3.45) 바깥 4.3m에서 포크(앞 0.75 ~ 1.9m)를 팔레트 밑으로 넣는다
    // 출하 지게차가 서는 자리: 팔레트 중심에서 4.6m (포크 1.9m가 팔레트 앞쪽에 들어간다) — 4.3m면 집고 돌 때 카운터웨이트가 바깥 줄 포장 상자(도어트림 0.86m · 3.41m까지)를 쓴다
    this.loc.PICK_DT = isZone(this.line) ? localLoc(sinkDef, 0, 4.6, '도어트림 적재 구역') : { ...this.loc.SINK, name: '완제품 적재장' };
    this.loc.PICK_EA = localLoc(sinkDef, 0, -4.6, 'e-axle 적재 구역');

    this.vehicles = [];
    for (let i = 0; i < m.vehicles; i++) {
      const v = new Mover(m.vehicleKind === 'agv' ? `AGV-${i + 1}` : `지게차-${i + 1}`, m.vehicleKind, chgLoc(i, m.vehicleKind), m.vehicleSpeed);
      v.battery = 60 + this.rand() * 40;
      this.vehicles.push(v);
    }
    // 확장 Zone 전용 자재 운반 (A-1 · A-2 각 1대): 물류존 AGV 중 뒤의 2대를 Zone 전용으로 돌린다 — 확장 선반 원재료를 Zone 자재 투입구로 (assignZoneVehicles)
    // 레거시는 물류 지게차가 1대뿐이라 Zone마다 유인 지게차를 1대씩 더 둔다
    const nv = this.vehicles.length, reuse = m.vehicleKind === 'agv' && nv >= 3;
    for (const [k, key] of Object.keys(ZONE_FAC).entries()) {
      const code = EXTRA_ZONES.find((Z) => Z.key === key).code;
      let v = reuse ? this.vehicles[nv - 2 + k] : null;
      if (!v) { v = new Mover(`${code} 지게차`, m.vehicleKind, chgLoc(this.vehicles.length, m.vehicleKind), m.vehicleSpeed); v.battery = 100; this.vehicles.push(v); }
      else v.id = `${code} AGV`;
      v.zone = key;
    }
    // 출하 지게차: 구분 적재장 → 뒷벽 출하 도크 → 트럭 야드 화물트럭 (레거시·자동화는 사람이 운전, 피지컬AI만 자율 지게차)
    this.forklifts = [new Mover(m.key === 'dark' ? '자율 지게차' : '출하 지게차 (유인)', 'forklift', { ...SHIP_PARK, aisle: 'BB', name: '출하 지게차 대기 (출하 도크 옆)' }   /* 뒤쪽 통로(z −32)로 오간다 — 가운데 통로 오른쪽 끝은 정밀검사존 */, m.key === 'traditional' ? 1.5 : m.key === 'smart' ? 1.9 : 2.1)];
    this.forklifts[0].shipper = true; this.forklifts[0].auto = m.key === 'dark';
    // 입고 지게차: 입고 도크(왼쪽 벽)에 접안한 공급사 트럭에서 팔레트를 내려 자재창고 랙에 넣는다 (피지컬AI만 자율)
    const rcv = new Mover(m.key === 'dark' ? '입고 자율 지게차' : '입고 지게차 (유인)', 'forklift', { ...INBOUND.park, aisle: 'FF', name: '입고 지게차 대기 (맨 아래)' }, m.key === 'traditional' ? 1.5 : m.key === 'smart' ? 1.9 : 2.1);
    rcv.receiver = true; rcv.auto = m.key === 'dark'; rcv.heading = INBOUND.park.heading; this.forklifts.push(rcv);   // 주차 방향: 건물 앞쪽(남쪽)을 향해
    this.inbound = new InboundYard(this);
    this.yard = new TruckYard(this);
    // 피지컬AI: 순찰 드론 (지상 교통과 높이가 달라 movers에는 넣지 않는다)
    // 순찰 드론 대수: 시설 크기(순찰 주기)와 인시던트 출동률로 산정한 값 (README '드론 운용 대수 산정', MODES.dark.drones)
    const nd = opts.drones ?? m.drones ?? 1;
    this.drones = m.key === 'dark' ? Array.from({ length: nd }, (_, i) => new PatrolDrone(this, i, nd)) : [];
    // 확장 Zone(A-1 유연생산 · A-2 적응가공)마다 드론 2대 — 자기 Zone 이착륙장에서 자기 Zone을 순찰하고 자기 Zone 인시던트에 출동 (zonedefs.js ZONE_FAC)
    if (m.key === 'dark') for (const key of [...Object.keys(ZONE_FAC), 'insp']) for (let i = 0; i < facOf(key).pads.length; i++) this.drones.push(new PatrolDrone(this, i, facOf(key).pads.length, key));   // + 정밀검사Zone 드론 2대
    this.techs = [];
    for (let i = 0; i < m.techs; i++) {
      const home = { ...LOC.TECH, ...roomDocks()[i % 2] };   // 정비실 양쪽 끝 충전 스테이션 (서로 마주 봄)   // 정비실 오른쪽 앞 대기 자리 — 도구 보관대로 드나드는 길(x 11~13.2, 17.2)과 떨어져 있다
      this.techs.push(new Mover(m.techKind === 'humanoid' ? `휴머노이드-정비${i + 1}` : `정비원-${i + 1}`, m.techKind, home, m.techSpeed));
    }
    // 확장 Zone 정비 인력 2명씩 — 자기 Zone 정비실(양쪽 끝 충전 스테이션)에서 대기하다 자기 Zone 셀 고장·정비에 출동 (레거시·자동화는 정비원, 피지컬AI는 정비 휴머노이드)
    for (const key of [...Object.keys(ZONE_FAC), 'insp']) {   // + 정밀검사Zone 정비 인력 2명 (정밀검사 정비실)
      const R = TECH_ROOMS[key], D = roomDocks(R), code = zoneDef(key).code;
      for (let i = 0; i < 2; i++) {
        const t = new Mover(m.techKind === 'humanoid' ? `${code} 휴머노이드-정비${i + 1}` : `${code} 정비원-${i + 1}`, m.techKind, { ...roomPt(-0.8, -3.0, R.label, R), ...D[i] }, m.techSpeed);
        t.zone = key; t.room = R; this.techs.push(t);
      }
    }
    // 무인공장: 부품 보충 휴머노이드 + 사족보행 순찰 로봇
    this.helpers = []; this.quads = []; this.partsReq = [];
    for (let i = 0; i < (m.helpers ?? 0); i++) {
      const h = new Mover(`휴머노이드-물류${i + 1}`, 'humanoid', { x: -39.55 + i * 1.7, z: 0.8 + LOGI_DZ, aisle: 'FF', name: '부품 보충 대기', heading: Math.PI, crossX: LOC.WH_LANE_OUT, backZ: -1.1 + LOGI_DZ, laneZ: LOC.WH_TOP_Z }, 1.6);   // 물류존과 오른쪽 로봇 통로 사이 물류 대기 줄 (x −40.4 ~ −37.0) 맨 아래 묶음 · 북쪽(앞 통로)을 향해
      h.role = 'supply'; h.carry = false; h.pick = { ...LOC.WH_PARTS, z: LOC.WH_PARTS.z - i * 1.4 };   // 휴머노이드마다 피킹 자리 분리 (부품 칸을 따라 북쪽으로)
      this.helpers.push(h);
    }
    for (let i = 0; i < (m.quadrupeds ?? 0); i++) {
      // 충전 스테이션: 왼쪽 확장동 위쪽 끝, 뒤쪽 시설 통로(z −32) 바로 남쪽 (x −39 중심, 2m 간격) — 통로를 보고 서서 뒤 통로 → 왼쪽 세로 통로로 순찰을 나간다
      const q = new Mover(`사족보행-${i + 1}`, 'quadruped', { x: -39.0 - (m.quadrupeds - 1) + i * 2, z: -28.0, aisle: 'BB', name: '사족보행 충전 스테이션' }, 1.2);
      q.round = i; q.scanning = null;
      q.battery = 55 + this.rand() * 40; q.chargeRate = 0.45;   // 도킹 충전 약 0.45%/초 (20→95% 약 3분)
      this.quads.push(q);
    }
    // 확장 Zone 물류 휴머노이드 2대씩 (피지컬AI): 물류 대기 줄의 Zone 도크 묶음에서 대기하다 자기 Zone 투입구 부품 키트가 줄면 확장 선반에서 꺼내 가져다 놓는다
    // 확장 Zone 사족보행 2대씩 (피지컬AI): 자기 Zone 스테이션에서 자기 Zone 셀을 순찰 점검
    for (const key of [...Object.keys(ZONE_FAC), 'insp']) {   // 정밀검사Zone은 사족보행만 (물류 휴머노이드 없음 — 투입 자재가 없다)
      const F = facOf(key), code = zoneDef(key).code;
      if (m.helpers && F.helpers) F.helpers.forEach((p, i) => {
        const h = new Mover(`${code} 휴머노이드-물류${i + 1}`, 'humanoid', { ...p, aisle: 'F', name: `${code} 부품 키트 대기`, heading: Math.PI, crossX: LOC.WH_LANE_OUT, laneZ: LOC.WH_TOP_Z }, 1.6);
        h.zone = key; h.role = 'kit'; h.carry = false; this.helpers.push(h);
      });
      if (m.quadrupeds) F.quads.forEach((p, i) => {
        const q = new Mover(`${code} 사족보행-${i + 1}`, 'quadruped', { ...p, aisle: F.quadAisle, name: `${code} 사족보행 충전 스테이션` }, 1.2);
        q.zone = key; q.round = i; q.scanning = null; q.heading = F.quadHeading;
        q.battery = 55 + this.zrand() * 40; q.chargeRate = 0.45;
        this.quads.push(q);
      });
    }
    // 확장 Zone 셀 (고장·정비 대상) — 셀 흐름은 zones.js가 돌리고, 건강도·고장·수리는 여기서 정밀조립Zone 셀과 같은 방식으로
    this.zoneCells = buildZoneCells(this);
    // 확장 Zone 투입구 부품 키트 (피지컬AI: 물류 휴머노이드가 채움 · 그 밖 단계는 확장 선반에서 바로 꺼냄)
    this.zoneKits = m.helpers ? Object.fromEntries(Object.keys(ZONE_FAC).map((k) => [k, ZONE_KIT.cap])) : null;
    this.zoneRaw = Object.fromEntries(Object.keys(ZONE_FAC).map((k) => [k, ZONE_SRC.cap - 8])); this.zoneRawIn = { flex: 0, adapt: 0 };   // 투입구 원재료 · 운반 중
    // 부품분류셀은 부품 선반 대신 양옆 키팅 구역의 서열 버퍼에서 키트를 꺼낸다 (js/sps.js) — 선반 재고·보충 휴머노이드 대상이 아니다
    if (m.partsCap) for (const st of this.processing) { if (this.zone && st.id === 'SORT') continue; st.parts = m.partsCap; st.partsReq = null; }
    // 부품분류셀 정비 자리: 셀 서쪽(입구 쪽) — 셀 앞(통로 쪽)은 키팅 구역이라 통로에서 곧장 내려오면 흐름 랙·컨베이어를 지난다
    if (this.zone) for (const st of this.processing) if (st.id === 'SORT') st.svc = localLoc(st.def, -3.0, 1.6, st.name);
    // 검사·포장셀 정비 자리: 셀 앞 가운데는 포장대·매거진·뚜껑 받침이라 뚜껑 받침 동쪽 바깥 (x 2.6 — 휴머노이드 팔꿈치가 받침에 닿지 않게)
    if (this.zone) for (const st of this.processing) if (st.id === 'PACK') st.svc = localLoc(st.def, 2.85, SVC_Z, st.name);
    // AMMR 셀: 대상물 하나마다 옆 부품 선반에서 부품을 가져와 작업한다 (레거시 단계는 사람이 대신 작업)
    for (const st of this.processing) {
      if (st.def.robot.kind !== 'ammr' || modeKey === 'traditional') continue;
      st.ammr = Array.from({ length: st.def.robot.count }, (_, i) => ({ i, side: i % 2 ? 1 : -1, phase: 'work', t: 0, pos: 0, turn: 0, carry: false, trips: 0, lastItem: null, battery: 92 - i * 9 }));
      this.planAmmrRacks(st);
    }
    this.workers = [];
    this.setupWorkers();
    // 정밀조립Zone: 조립 대상물을 싣고 셀 사이를 오가는 AMR (컨베이어 대신)
    this.carriers = [];
    if (this.useAMR) {
      for (let i = 0; i < ZONE_AMR.count; i++) {
        const c = new Mover(`AMR-${String(i + 1).padStart(2, '0')}`, 'carrier', amrPark(i), ZONE_AMR.returnSpeed);
        c.state = 'park'; c.slot = i; c.heading = -Math.PI / 2; c.battery = 100 - ((i * 7) % 28);   // 대수마다 엇갈린 잔량으로 시작
        this.carriers.push(c);
      }
    }
    // 충돌 회피: 모든 이동체가 서로를 감지한다 (우선순위: 운반 중 AMR·AGV > 정비 > 기타)
    this.movers = [...this.carriers, ...this.vehicles, ...this.forklifts, ...this.techs, ...this.helpers, ...this.quads, ...this.workers];
    const prio = { carrier: 5, agv: 4, forklift: 4, humanoid: 3, human: 3, robot: 3, quadruped: 1, worker: 2 };
    this.movers.forEach((m, i) => { m.prio = (prio[m.kind] ?? 1) * 100 - i; m.sense = this.sense; m.hazard = this.moverHazard; m.hazardOut = this.hazardOut; if (m.kind === 'humanoid' || m.kind === 'human' || m.kind === 'quadruped') { m.wm = () => this.walkmap; m.others = () => this.movers; } });   // 걸어 다니는 이동체: 보행 지도 (화면에서 만들어 넣는다 — js/walkmap.js · 없으면 그대로)
    // 휴머노이드 충전 도크(대기 자리 뒤 기둥·바닥 판)는 움직이지 않는 장애물 — 다른 이동체는 서 있는 로봇처럼 돌아가고, 도크 주인은 자기 도크를 무시한다
    this.docks = this.movers.filter((m) => m.kind === 'humanoid' && m.home?.heading != null).map((m) => ({
      id: `${m.id} 충전 도크`, kind: 'dock', owner: m, x: m.home.x - Math.sin(m.home.heading) * 0.2, z: m.home.z - Math.cos(m.home.heading) * 0.2,
      idle: true, steps: [], moving: false, prio: 1e9, blockedOn: null, heading: m.home.heading,
    }));
    this.senseList = [...this.movers, ...this.docks];
    this.extMovers = [];
    // 직선 구간이 충전 도크(바닥 판·기둥 + 여유 0.3m)를 지나는지 — 자기 도크에 앞에서 들어가거나 나오는 경우는 제외
    const dockHit = (m, to) => {
      for (const d of this.docks) {
        const H = d.owner.home, h = H.heading, c = Math.cos(h), sn = Math.sin(h);
        const own = d.owner === m && (Math.hypot(to.x - H.x, to.z - H.z) < 1.3 || Math.hypot(m.x - H.x, m.z - H.z) < 1.3);
        if (own) continue;
        for (let k = 0; k <= 20; k++) { const px = m.x + (to.x - m.x) * k / 20, pz = m.z + (to.z - m.z) * k / 20, rx = px - H.x, rz = pz - H.z, lx = rx * c - rz * sn, lz = rx * sn + rz * c;
          if (Math.abs(lx) < 0.78 && lz < 0.78 && lz > -0.82) return true; }
      }
      return false;
    };
    for (const m of this.movers) if (m.kind === 'humanoid' || m.kind === 'human') m.dockHit = dockHit;
    // 선분 a→b가 남의 충전 도크(바닥 판 + 이동체 크기 여유)를 지나는지 — 우선 통행으로 우회점을 버릴 때 도크를 비켜 가는 데 쓴다
    const segDock = (a, b, m) => this.docks.some((d) => {
      if (d.owner === m) return false;
      const H = d.owner.home, c = Math.cos(H.heading), sn = Math.sin(H.heading), r = 0.475 + moverRadius(m) * 0.7 + 0.1;
      for (let k = 0; k <= 24; k++) { const px = a.x + (b.x - a.x) * k / 24, pz = a.z + (b.z - a.z) * k / 24, rx = px - H.x, rz = pz - H.z, lx = rx * c - rz * sn, lz = rx * sn + rz * c; if (Math.abs(lx) < r && lz < r && lz > -0.52 - r) return true; }
      return false;
    });
    for (const m of this.movers) m.segDock = segDock;
    // 점이 충전 도크(바닥 판·기둥 + 여유 0.45m) 위인지 — 자기 도크 제외
    // 자기 도크는 앞쪽(서는 자리)만 허용 — 뒤(기둥 쪽)로 비켜서다 도크 뒤를 돌아 맴돌지 않게
    const dockAt = (p, m) => this.docks.some((d) => { const H = d.owner.home, c = Math.cos(H.heading), sn = Math.sin(H.heading), rx = p.x - H.x, rz = p.z - H.z, lx = rx * c - rz * sn, lz = rx * sn + rz * c; return d.owner === m ? Math.abs(lx) < 0.93 && lz < 0.1 && lz > -1.6 : Math.abs(lx) < 0.93 && lz < 0.93 && lz > -1.6; });   // 도크 뒤 1.6m까지 금지 — 비켜서다 도크 뒤로 들어가 맴돌지 않게
    // 미니로드 몸체(두 줄 4단 선반 ①·② · 동쪽 면 x −44.15)도 비켜설 수 없는 자리 — 우회점이 선반 면 안쪽에 잡혀 휴머노이드가 선반을 파고들었다 (몸 반경 − 2cm 여유 · AGV는 차폭 반 0.55m — tests/logistics.mjs 간섭 기준과 같음)
    const ML_BODY = { x0: WH_RACK.x - MINILOAD.half, x1: WH_RACK.x + MINILOAD.half, z0: XRACK.z - XRACK.len / 2, z1: WH_RACK.z + 5.1 };
    const inMiniload = (p, m) => { const r = (m ? (m.kind === 'agv' ? 0.55 : moverRadius(m)) : 0.5) - 0.02, dx = Math.max(ML_BODY.x0 - p.x, 0, p.x - ML_BODY.x1), dz = Math.max(ML_BODY.z0 - p.z, 0, p.z - ML_BODY.z1); return Math.hypot(dx, dz) < r; };
    for (const m of this.movers) m.dockAt = (p, mm) => dockAt(p, mm) || inMiniload(p, mm);
    this.assignIds();
    // 피지컬AI: VLA 셀(6축 협동·산업용 로봇, AMMR)과 VLA 학습·배포 파이프라인
    for (const st of this.processing) st.vlaCell = m.key === 'dark' && ['cobot', 'articulated', 'ammr', 'humanoid'].includes(st.def.robot?.kind);
    new VLAPipeline(this);
    new AIOSPipeline(this);
    new FleetControl(this);   // AMR·AGV 관제: 전체 속도 배율 · 전체 정지/시작 (js/fleet.js)
    new SecurityLayer(this).register();   // 피지컬AI 다중 계층 보안 (총괄4): 에이전트 신원(DID/VC) · 데이터·IP · AI 모델 · OT
    this.cctvAgent = new CCTVAgent(this);   // 피지컬AI: CCTV 에이전트 (영상 감시 · 오케스트레이터 보고 · 이벤트 이력)
    this.net = new Private5G(this);   // Private 5G 특화망: 음영 없는 기지국 배치 · 이동 로봇 5G 모뎀 · 핸드오버 · 무손실 업링크 (자동화·피지컬AI)
    this.fac = new FacLedger(this);   // FAC(FacOS 업무 기록): 발주·재고·설비보전 (자동화·피지컬AI)
    new ProductTrace(this, seed);   // 제품 추적 관리: 계보 · 공장 환경 센서 · 불량 사례·AI 원인 분석 (js/trace.js)
    if (this.zone) new SerialHub(this, seed);   // 2단 ID: 투입 WIP ID → 최종 검사 합격 시 제품 시리얼·QR/DataMatrix 마킹 · 출하 SSCC · 샘플 NG 봉쇄·처분 (js/serial.js)
    new CapaManager(this);   // 품질 불량 → Zone·총괄 오케스트레이터 8D CAPA → 운영 정책 반영 (js/capa.js)
    if (!this.quiet || opts.sensors) new SensorNet(this);   // 환경·설비 상태 센서망 — 센서 → 셀 엣지 → 게이트웨이 → 존 서버 → 공장 중앙 (js/sensors.js · 헤드리스 시험·트윈은 opts.sensors일 때만)
    new QualityComm(this);   // 불량 판정 리포트 → 메인 서버 → RCA 서버 통신 · 품질 통신 pcap (js/qcomm.js)
    new FactoryOS(this);   // FacOS 계층: 공장 오케스트레이터(FacOS) · 정밀조립 Manufacturing Agent · 셀 OCS · A2A 메시지 (js/factoryos.js)
    new WasherMonitor(this);   // 적응가공 유압블록 세척기 공정 데이터 · 청정도 · 필터 정비 요청 (js/washer.js)
    new CmmCellMonitor(this);
    new MatlCellMonitor(this);
    new KitMonitor(this);   // 유연생산 C01 키팅 구역·키트 검증·보울 피더·흐름 랙 재고 데이터 (js/kitcell.js)   // 적응가공 소재 식별셀 ID·재질·3D 스캔·가공 여유 데이터 (js/matlcell.js)   // 적응가공 CMM 셀 측정실·온도 보정·파지·리워크 데이터 (js/cmmcell.js)
    new SpsMonitor(this);   // 정밀조립Zone 서열 키팅(부품분류셀 양옆 키팅 구역 · AMR 키트 포켓) · 라인사이드 투빈 칸반 (js/sps.js)
    new MachineMonitor(this);   // 적응가공 가공기 상태 감시 · 공구 상태 · 엣지 AI 예지보전 → 공장 오케스트레이터 보고 · 서버 전송 · AAS (js/machmon.js)
    new ZoneKpi(this, seed);   // Zone 운영 분석: OEE · 손실·NG 파레토 · 관리도 · 공정–품질 상관 (js/zonekpi.js — Zone 대시보드 · 설비 대시보드)
  }

  // 설비·로봇 고유 ID — 현황판·라벨·텔레메트리·데이터 연동에 같은 ID를 쓴다 (사람은 제외)
  assignIds() {
    const two = (n) => String(n).padStart(2, '0');
    this.stations[0].uid = 'AS-01';                                     // 자재 투입 로봇셀
    this.stations[this.stations.length - 1].uid = 'PL-01';              // 완제품·구분 적재장
    this.processing.forEach((st, k) => {
      st.uid = `CL-${two(k + 1)}`;
      st.robotUids = Array.from({ length: st.def.robot?.count ?? 0 }, (_, i) => `RB-${two(k + 1)}-${i + 1}`);
    });
    (this.standby ?? []).forEach((st, k) => { st.uid = `CL-S${k + 1}`; });
    // 부품분류셀 키팅 구역 피킹 로봇 (도어트림 K1 · e-axle K2 — 셀 로봇 다음 번호로 클릭·정보 창 · 레거시는 작업자)
    for (const st of this.processing) if (this.zone && st.id === 'SORT' && this.mode.key !== 'traditional') st.spsUids = ['RB-01-K1', 'RB-01-K2'];
    this.sinkRobotUids = this.zone ? ['RB-PL-1', 'RB-PL-2'] : [];
    this.carriers.forEach((m, i) => { m.uid = `AM-${two(i + 1)}`; });
    this.vehicles.forEach((m, i) => { m.uid = `${m.kind === 'agv' ? 'AG' : 'FL'}-${two(i + 1)}`; });
    this.forklifts.forEach((m) => { m.uid = m.receiver ? 'FL-R1' : 'FL-S1'; });
    this.techs.filter((m) => m.kind !== 'human').forEach((m, i) => { m.uid = `${m.kind === 'humanoid' ? 'HM-M' : 'MR-'}${i + 1}`; });
    this.helpers.forEach((m, i) => { m.uid = `HM-L${i + 1}`; });
    this.quads.forEach((m, i) => { m.uid = `QD-${two(i + 1)}`; });
    this.drones.forEach((m, i) => { m.uid = `DR-${two(i + 1)}`; });
  }

  // 진행 방향 앞(차폭 안)에 있는 가장 가까운 이동체 — 셀 안을 달리는 운반 AMR(state 'line')은 전용 경로라 제외
  // 지게차는 원(반지름 1m)이 아니라 차체 + 앞으로 1.9m 나온 포크까지가 차지하는 자리 — 포크가 다른 로봇·사람과 겹치지 않게
  //  · 지게차가 감지할 때: 포크 끝(+1.9m)보다 0.5m 앞까지 포크 폭(±0.5m) 안을 본다
  //  · 다른 이동체가 감지할 때: 지게차 차체·포크 선분(뒤 0.8m ~ 앞 1.45m, 반폭 0.55m)에 내 앞길(반지름 + 0.5m)이 닿으면 멈춘다
  // 시뮬레이션 밖에서 움직이는 이동체(확장 Zone 운반 AMR — zones.js)를 진로 감지에 넣는다: 정비·사족보행·휴머노이드·AGV가 라인 AMR처럼 양보하거나 돌아간다
  setExternalMovers(list) { this.extMovers = list; this.senseList = [...this.movers, ...this.docks, ...list]; }
  sense = (m, dir) => {
    let best = null, bd = Infinity;
    const rm = moverRadius(m);
    const segDist = (ax, az, bx, bz, px, pz) => { const vx = bx - ax, vz = bz - az, L = vx * vx + vz * vz || 1; const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / L)); return Math.hypot(px - ax - vx * t, pz - az - vz * t); };
    // 현장 이벤트 처리 담당은 그 이벤트 때문에 멈춰 기다리는 이동체(지게차 포크 포함)를 비켜 지나간다 — 현장 주변에 선 차량에 막혀 맴돌지 않게
    const onScene = this.fieldEvents?.length ? this.fieldEvents.find((ev) => !ev.cleared && ev.responder === m.id) : null;
    for (const o of this.senseList ?? this.movers) {
      if (o === m || o.state === 'line') continue;
      if (onScene && o.hzWait?.ev === onScene) continue;
      if (o.owner === m) { const e = m.path?.[m.path.length - 1]; if (!e || Math.hypot(e.x - m.home.x, e.z - m.home.z) < 1.3) continue; }   // 자기 도크는 들어가고 나올 때만 무시 — 그 밖에는 자기 도크 기둥도 피한다
      // 나란한 도크 앞 줄(도크 앞 1.1m)을 따라 옆 도크 앞을 지나는 것은 정해진 동선 — 옆 도크를 장애물로 보지 않는다
      if (o.kind === 'dock' && m.home?.heading != null && o.heading === m.home.heading && Math.abs(Math.sin(o.heading) * (m.x - o.owner.home.x) + Math.cos(o.heading) * (m.z - o.owner.home.z) - 1.1) < 0.4 && Math.abs(dir.x * Math.sin(o.heading) + dir.z * Math.cos(o.heading)) < 0.3) continue;
      const rx = o.x - m.x, rz = o.z - m.z;
      const along = rx * dir.x + rz * dir.z;
      const R = rm + moverRadius(o);
      const lateral = Math.abs(rx * dir.z - rz * dir.x);
      let hit = along > 0.15 && along < R + 0.5 && lateral < (moverWidth(m) + moverWidth(o)) / 2 + 0.1;
      if (!hit && m.kind === 'forklift' && along > 0.15) hit = along < FORK.reach + 0.5 + moverRadius(o) && lateral < FORK.half + moverRadius(o);
      if (!hit && o.kind === 'forklift') {
        const hx = Math.sin(o.heading), hz = Math.cos(o.heading);
        const ax = o.x - hx * FORK.back, az = o.z - hz * FORK.back, bx = o.x + hx * FORK.front, bz = o.z + hz * FORK.front;
        // 내 앞길 위 몇 점(지금 자리 → 앞으로 반지름 + 0.5m)에서 지게차 차체·포크 선분까지 거리
        // 다가가는 쪽으로만 막는다 — 이미 포크 가까이 있으면 멀어지는 쪽(비켜서기·물러나기)은 언제나 허용
        const d0 = segDist(ax, az, bx, bz, m.x, m.z);
        for (let k = 1; k <= 3 && !hit; k++) { const f = (k / 3) * (rm + 0.5), d = segDist(ax, az, bx, bz, m.x + dir.x * f, m.z + dir.z * f); hit = d < FORK.half + rm * 0.9 && d < d0 - 1e-3; }
      }
      if (hit && Math.max(along, 0.16) < bd) { bd = Math.max(along, 0.16); best = o; }
    }
    return best;
  };

  // 운반 AMR이 싣고 있는 대상물 (라인 위 AMR은 대상물과 함께 그려진다)
  itemOfCarrier(c) {
    for (const cv of this.conveyors) for (const e of cv.items) if (e.item.carrier === c) return e.item;
    for (const st of this.processing) if (st.item?.carrier === c) return st.item;
    return null;
  }
  outFor(st, item) { return st.outs[item?.product] ?? st.outs['*']; }
  queueLen(st) { return st.ins.reduce((n, c) => n + c.items.length, 0); }
  // AMMR 부품 선반 배치 — 기본은 셀 긴 쪽 바깥(로봇 작업 위치에서 약 1m), 그 자리가 통로·AMR 경로·다른 셀과 겹치면
  // 셀 옆쪽(진행 방향 앞/뒤, 로봇과 같은 줄)으로 옮긴다. 로봇마다 { mode, rack(셀 기준 중심), pick(피킹 위치), travel } 를 정한다.
  // 슬롯 배치는 factory.js placeRobots와 같다.
  planAmmrRacks(st) {
    const zone = this.zone, zr = 1.7;
    const fc = zone && (st.id === 'DT_FAST' || st.id === 'EA_FAST'), x0 = fc ? 0 : -0.75;   // 체결셀(머리 위 갠트리 없음): 앞 두 대는 AMR 도킹 영역 가운데 맞은편 (factory.js placeRobots)
    const slots = zone ? [[x0, -1], [x0, 1], [0.95, -1], [0.95, 1]] : [[-0.6, -1], [0.6, 1], [1.3, -1], [-1.3, 1]];
    // 부품분류셀: 선반 대신 셀 양옆 키팅 구역의 키트 컨베이어(서열 버퍼) — 로봇은 자기 쪽 컨베이어 앞까지 나가 키트를 꺼낸다 (js/sps.js SPS_GEO)
    // 검사·포장셀: 선반 대신 셀 밖 포장대 · 매거진 · 뚜껑 랙 (js/pack.js) — 대기 자리는 AMR 가운데 맞은편, 포장대 앞까지 나간다
    if (zone && st.id === 'PACK') {
      const G = PACK_GEO;
      st.ammrRacks = st.ammr.map((u, i) => { const [sx0, side] = slots[i] ?? slots[0], sx = i < 2 ? 0 : sx0; return { mode: 'z', sps: true, rack: { x: sx, z: side * G.table.z }, pick: { x: sx, z: side * G.ammr.out }, side, slot: { x: sx, z: side * AMMR.slotZ } }; });
      for (const [i, u] of st.ammr.entries()) { const p = st.ammrRacks[i]; u.rack = p; u.travel = Math.abs(p.pick.z - p.slot.z); }
      return;
    }
    if (zone && st.id === 'SORT') {
      const G = SPS_GEO;
      // 대기 자리는 AMR 가운데 맞은편(x 0) — 키트 포켓 앞뒤 칸에 양팔이 고르게 닿고, 컨베이어 맨 앞 칸(x 0)으로 곧장 나간다 (3·4번째 로봇은 원래 자리)
      st.ammrRacks = st.ammr.map((u, i) => { const [sx0, side] = slots[i] ?? slots[0], sx = i < 2 ? 0 : sx0; return { mode: 'z', sps: true, rack: { x: sx, z: side * G.conv.z }, pick: { x: sx, z: side * G.pickZ }, side, slot: { x: sx, z: side * AMMR.slotZ } }; });
      for (const [i, u] of st.ammr.entries()) { const p = st.ammrRacks[i]; u.rack = p; u.travel = Math.abs(p.pick.z - p.slot.z); }
      return;
    }
    const RW = 1.46, RD = 0.52, M = 0.35;   // 선반 폭·깊이, 여유
    const worldRect = (cx, cz, w, d) => {   // 셀 기준 사각형 → 월드 AABB
      const pts = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([a, b]) => toWorld(st.def, cx + a, cz + b));
      return { x0: Math.min(...pts.map((p) => p.x)) - M, x1: Math.max(...pts.map((p) => p.x)) + M, z0: Math.min(...pts.map((p) => p.z)) - M, z1: Math.max(...pts.map((p) => p.z)) + M };
    };
    const segDist = (r, a, b) => {   // 선분과 사각형(AABB) 사이 최소 거리 (근사: 선분 위 샘플)
      let best = Infinity;
      for (let k = 0; k <= 20; k++) { const x = a.x + (b.x - a.x) * k / 20, z = a.z + (b.z - a.z) * k / 20; const dx = Math.max(r.x0 - x, 0, x - r.x1), dz = Math.max(r.z0 - z, 0, z - r.z1); best = Math.min(best, Math.hypot(dx, dz)); }
      return best;
    };
    const conflicts = (r) => {
      const why = [];
      if (r.x0 < -37.5 || r.x1 > 37.5 || r.z0 < -19.5 || r.z1 > 19.5) why.push('바닥 밖');
      for (const az of [AISLE.F, AISLE.B]) if (r.z1 > az - 1.3 && r.z0 < az + 1.3) why.push('통로');
      for (const c of this.conveyors) for (let k = 1; k < c.path.length; k++) if (segDist(r, c.path[k - 1], c.path[k]) < 0.55) { why.push('AMR 경로'); break; }
      for (const o of this.stations) if (o !== st) { const h = o.type === 'source' || o.type === 'sink' ? 1.8 : 2.3; if (r.x1 > o.x - h && r.x0 < o.x + h && r.z1 > o.z - 2.3 && r.z0 < o.z + 2.3) why.push(`${o.name} 셀`); }
      return why;
    };
    const plan = st.ammr.map((u, i) => {
      const [sx, side] = slots[i] ?? slots[0];
      const zMode = { mode: 'z', rack: { x: slots.find((q) => q[1] === side)[0], z: side * AMMR.rackZ }, pick: { x: sx, z: side * AMMR.pickZ }, side, slot: { x: sx, z: side * AMMR.slotZ } };
      const dir = sx > 0 ? 1 : -1;
      const xMode = { mode: 'x', dir, rack: { x: dir * 3.6, z: side * AMMR.slotZ }, pick: { x: dir * 2.85, z: side * AMMR.slotZ }, side, slot: { x: sx, z: side * AMMR.slotZ } };
      const cz = conflicts(worldRect(zMode.rack.x, zMode.rack.z, RW, RD));
      if (!cz.length) return zMode;
      const cx = conflicts(worldRect(xMode.rack.x, xMode.rack.z, RD, RW));
      return cx.length <= cz.length ? { ...xMode, moved: cz } : { ...zMode, blocked: cz };
    });
    for (const [i, u] of st.ammr.entries()) { const p = plan[i]; u.rack = p; u.travel = Math.hypot(p.pick.x - p.slot.x, p.pick.z - p.slot.z); }
    st.ammrRacks = plan;
  }

  // 운전 중 혼류 비율 변경 (대화 지시) — 다음 투입부터 새 비율로 평준화한다
  setMix(key) {
    if (!this.zone || !ZONE_MIXES[key]) return false;
    this.line = { ...this.line, mix: key }; this.mix = ZONE_MIXES[key].w; this.mixBase = { ...this.releasedBy };
    return true;
  }
  nextProduct() {
    let best = null, bv = Infinity;
    for (const [p, w] of Object.entries(this.mix)) {
      if (!w) continue;
      const v = (this.releasedBy[p] - this.mixBase[p] + 1) / w;
      if (v < bv) { bv = v; best = p; }
    }
    return best;
  }

  // ── 운반 AMR ─────────────────────────────
  updateCarriers(dt) {
    const cs = this.carriers;
    if (!cs.length) return;
    // 투입 스테이션에 빈 AMR이 없으면 대기열에서 가장 가까운 AMR을 부른다
    // 선행 배차(amrStage): 운영 정책(AIOS)이 2 이상이면 다음 AMR을 미리 불러 진입로 끝에서 대기시킨다
    // AMR_LEAD: AMR 스테이션을 적응가공Zone 앞으로 옮겨 늘어난 주행 거리만큼 항상 더 미리 부른다 (zonedefs.js)
    const stage = (this.mode.amrStage ?? 1) + AMR_LEAD, coming = cs.filter((c) => c.state === 'toSrc' || c.state === 'docking' || c.state === 'atSrc').length;
    if (!this.releaseHold && coming < stage) {
      // 운행 제외 AMR(관제)은 배차 안 함 · 배터리가 저전압 기준 + 10%p 아래면 대기열 무선 충전으로 그만큼 찰 때까지 배차하지 않는다
      // — AMR 스테이션이 투입구에서 멀어져(zonedefs.js) 한 바퀴 주행이 길어졌기 때문 (정차 위치 기회 충전만으로는 모자랄 수 있다)
      const c = cs.filter((c) => c.state === 'park' && !c.outOfService && c.battery >= BATTERY.carrier.low + 10).sort((a, b) => b.z - a.z)[0];   // 출구(남쪽 끝)에 가장 가까운 AMR
      if (c) {
        c.state = 'toSrc'; c.slot = null;
        // 앞서 출발한 AMR이 투입 위치를 충분히 벗어날 때까지 진입로 끝에서 기다렸다가 들어간다
        // 진입로는 한 줄: 진입로 끝(게이트) 2.6m 뒤 대기 지점까지 와서, 게이트에 다른 AMR이 없을 때만 게이트로 들어간다
        // (두 AMR이 같은 게이트를 두고 비켜서기를 되풀이하는 교착을 막는다)
        const via = amrDockVia(c), gate = via.pop(), out = this.stations[0].out;
        // 진입로 대기 자리: 게이트 서쪽 2.6m부터 — 왼쪽 세로 통로(x −36.8 ~ −34.2)는 비워 두고 그 너머에 이어 선다 (line.js amrEntrySlot)
        // AMR마다 자기 자리로 가서 기다리고, 앞자리가 비면 한 칸씩 당긴다 (앞 AMR 뒤에 막혀 서 있지 않게) · 대기 자리마다 무선 충전
        const slot = (k) => amrEntrySlot(gate, k);
        const advance = () => [
          { until: () => (c.qk === 0 ? !cs.some((k) => k !== c && k.atGate) : !cs.some((k) => k !== c && k.qk === c.qk - 1)), task: '투입 진입 대기열' },
          { do: () => {
            if (c.qk > 0) { c.qk--; c.steps.splice(1, 0, { go: slot(c.qk), via: [] }, ...advance()); return; }
            c.qk = null; c.atGate = true;
          } },
        ];
        // 대기 번호는 한 줄 진입로(z 0, 출동 차로 남쪽 끝)에 들어선 순서대로 받는다 — 같은 틱에 여러 대를 불러도 먼저 들어온 AMR이 앞자리
        const top = via.pop();
        c.setTask('투입 위치로', [
          { go: { ...top, aisle: 'F' }, via },
          { do: () => {
            c.qk = Math.max(-1, ...cs.filter((k) => k !== c && k.qk != null).map((k) => k.qk)) + 1;   // 맨 뒷자리 (앞 AMR이 당기는 중이어도 번호가 겹치지 않게)
            c.steps.splice(1, 0, { go: slot(c.qk), via: [] }, ...advance());
          } },
          { go: { ...gate, aisle: 'F' }, via: [] },
          { until: () => (!out.items.length || out.items[out.items.length - 1].s > 3.4) && !cs.some((k) => k !== c && (k.state === 'docking' || k.state === 'atSrc')) },
          { do: () => { c.state = 'docking'; c.atGate = false; } },
          { go: AMR_DOCK, via: [] },
          { do: () => { c.state = 'atSrc'; c.heading = Math.PI / 2; } },
        ]);
      }
    }
    for (const c of cs) if (c.state !== 'line') c.update(dt);
    this.syncLineCarriers(dt);
  }

  // 대상물을 싣고 라인 위(셀 사이 경로·셀 내부)에 있는 AMR의 위치·방위·주행 상태를 대상물 위치와 맞춘다.
  // (라인 위 AMR은 대상물과 함께 움직이므로, 텔레메트리·AAS 데이터가 멈추지 않게 매 스텝 갱신)
  syncLineCarriers(dt) {
    const place = (c, x, z, heading, info) => {
      const d = Math.hypot(x - c.x, z - c.z);
      c.moving = d > 1e-4; c.dist += d;
      if (c.moving) c.heading = heading;
      c.x = x; c.z = z; c.lineInfo = info; c.blockedOn = null;
    };
    for (const cv of this.conveyors) cv.items.forEach((e, i) => {
      const c = e.item.carrier; if (!c) return;
      const q = pointAt(cv.path, e.s), a = pointAt(cv.path, Math.max(0, e.s - 0.2)), b = pointAt(cv.path, Math.min(cv.len, e.s + 0.2));
      const atEnd = e.s >= cv.len - 1e-6;
      const ahead = i > 0 && cv.items[i - 1].s - e.s <= cv.spacing + 1e-3;
      place(c, q.x, q.z, Math.atan2(b.x - a.x, b.z - a.z), {
        where: 'path', from: cv.from.id, to: cv.to.id, s: e.s, len: cv.len,
        phase: atEnd ? `${cv.to.name} 입구 대기` : ahead ? '앞 AMR 간격 유지 대기' : `${cv.from.name} → ${cv.to.name} 이동`,
      });
    });
    for (const st of this.processing) {
      const c = st.item?.carrier; if (!c) continue;
      const k = this.entryK(st);   // 입구 → 셀 중앙 진입 (화면과 같은 시간)
      const from = st.itemFrom ?? toWorld(st.def, -2, 0);
      const p = { x: from.x + (st.x - from.x) * k, z: from.z + (st.z - from.z) * k };
      const dir = toWorld(st.def, 1, 0);
      place(c, p.x, p.z, Math.atan2(dir.x - st.x, dir.z - st.z), {
        where: 'cell', station: st.id,
        phase: k < 1 ? `${st.name} 진입 중` : st.state === 'BUSY' ? `${st.name} 정차 — 작업 중 (${Math.round(st.progress * 100)}%)`
          : st.state === 'BLOCKED' ? `${st.name} 정차 — 다음 구간 대기` : st.state === 'DOWN' ? `${st.name} 정차 — 설비 고장` : st.state === 'MAINT' ? `${st.name} 정차 — 정비 중` : `${st.name} 정차`,
      });
    }
  }
  // 적재장에서 제품을 내려놓은 AMR을 AMR 전용 복귀로로 빈 대기 자리에 돌려보낸다
  releaseCarrier(item, def) {
    const c = item.carrier; if (!c) return;
    item.carrier = null;
    const used = new Set(this.carriers.map((k) => k.slot).filter((k) => k != null));
    let slot = 0; while (used.has(slot)) slot++;
    const park = amrPark(slot);
    // 적재장 입구(현재 위치)에서 하역 위치(적재장 중앙)로 들어가 내려놓은 뒤 복귀한다
    const dock = { x: def.x, z: def.z ?? 0 };
    c.loc = { ...dock, aisle: 'F' };
    c.state = 'return'; c.slot = slot; c.path = null; c.detourPts = 0;
    // 구분 적재장: AMR은 이미 가운데 정지 구간까지 들어가 적재 로봇이 박스를 집었다 — 그 자리(진행 방향 그대로)에서 바로 복귀 (입구로 되돌아갔다 다시 들어오지 않는다)
    const inside = item.enterT != null;
    if (inside) { const P = this.stations[this.stations.length - 1].ins[0]?.path, a = P?.[P.length - 2], b = P?.[P.length - 1]; c.x = dock.x; c.z = dock.z; if (a && b) c.heading = Math.atan2(b.x - a.x, b.z - a.z); }
    c.setTask('빈 AMR 복귀', [
      ...(inside ? [] : [{ go: { ...dock, aisle: 'F', name: '하역 위치' }, via: [] }, { wait: 2 }]),
      { go: park, via: amrReturnVia(dock, park) },
      { do: () => { c.state = 'park'; c.heading = -Math.PI / 2; c.qk = null; } },   // 대기 자리에서 서쪽(출동 차로)을 보고 선다
    ]);
  }


  setupWorkers() {
    const k = this.mode.key;
    const add = (id, role, x, z, heading = Math.PI, patrol = null) => {
      const w = new Mover(id, 'worker', { x, z, aisle: z > 0 ? 'F' : 'B' }, 1.15);
      w.role = role; w.heading = heading; w.patrol = patrol; w.station = null;
      this.workers.push(w); return w;
    };
    if (k === 'traditional') {
      for (const st of this.stations) {
        const edge = st.type === 'source' || st.type === 'sink';
        const packZ = this.zone && st.id === 'PACK';   // 검사·포장셀: 작업자는 포장대·매거진·AMR 사이 (협동로봇 자리 — js/pack.js)
        const op = packZ ? toWorld(st.def, PACK_GEO.arm.x, PACK_GEO.arm.z) : toWorld(st.def, edge ? -2.3 : -1.0, edge ? 1.2 : 2.4);
        const w = add(`작업자-${st.id}`, st.def.inspect ? '검사원' : '작업자', op.x, op.z);
        w.station = st;
        // 로봇 대수만큼 수작업 인원 배치 (2번째부터는 라인 뒤편)
        for (let k = 1; k < (st.def.robot?.count ?? 0); k++) {
          const ep = packZ && k === 1 ? toWorld(st.def, PACK_GEO.arm.x, -PACK_GEO.arm.z) : toWorld(st.def, -1.2 + (k - 1) * 1.2, -2.4);
          const e = add(`작업자-${st.id}-${k + 1}`, '작업자', ep.x, ep.z, 0);
          e.station = st;
        }
      }
      add('자재 담당', '작업자', -41.5, 3.4, -Math.PI / 2);
      add('출하 담당', '작업자', SHIP.wallX - 1.6, -41.8, Math.PI / 2);   // 출하 도크와 뒷벽 사이 모서리 (지게차 동선 밖)
      // 순찰 반환점·보행로는 통로 바깥 보행로(z=±11.2, 가까운 차량 차로에서 1.5m) — 엇갈리는 차량을 막지 않는다
      add('작업반장', '반장', -20, 11.2, Math.PI / 2, [
        { x: -20, z: 11.2, aisle: 'F' }, { x: 24, z: 11.2, aisle: 'F' },
      ]);
    } else if (k === 'smart') {
      add('모니터링-1', '모니터링', -10, 11.2, Math.PI / 2, [
        { x: -24, z: 11.2, aisle: 'F' }, { x: 26, z: 11.2, aisle: 'F' },
      ]);
      add('모니터링-2', '모니터링', 10, -11.2, -Math.PI / 2, [
        { x: 20, z: -11.2, aisle: 'B' }, { x: -20, z: -11.2, aisle: 'B' },
      ]);
      add('관제 오퍼레이터', '관제', LOC.CTRL.x, LOC.CTRL.z, Math.PI);
    }
  }

  peopleOnSite() {
    return this.workers.length + this.techs.filter((t) => t.kind === 'human').length + (this.mode.vehicleKind === 'forklift' ? this.vehicles.length : 0) + this.forklifts.filter((f) => !f.auto).length;
  }

  log(level, title, body = {}) {
    this.aios?.onLog(level, title, body);   // 운영 의사결정 → AIOS 데이터
    if (this.quiet) return;
    this.logs.unshift({ id: ++this.logSeq, t: this.time, level, title, ...body });
    if (this.logs.length > 160) this.logs.pop();
  }

  emit(type, data) { if (!this.quiet) this.events.push({ type, ...data }); }

  // ── 컨베이어 ─────────────────────────────
  // 셀 진입 진행률 (0 → 1): 입구(들어온 경로 끝)에서 셀 중앙까지 — 2m보다 먼 입구(포장셀 합류 대기 자리 4m)는 그만큼 오래 걸려 라인 속도로 들어간다
  entryK(st) { const f = st.itemFrom, d = f ? Math.hypot(st.x - f.x, st.z - f.z) : 2; return Math.min(1, (st.itemT ?? 0) / (this.entryTime * Math.max(1, d / 2))); }
  hasSpace(c) { return !c.items.length || c.items[c.items.length - 1].s >= c.spacing; }
  // 셀로 보내도 되는가: AMR 운반이면 셀마다 들어오는 AMR은 한 대만 — 셀이 작업 중이면 그 한 대가 셀 앞(입구 대기 자리)에서 기다리고,
  // 다음 AMR은 앞 셀 안에서 작업을 마친 채 기다린다 (경로에 줄 세우지 않음 · 합류 셀(포장)은 두 차로를 합쳐 한 대)
  canSend(c) { return this.hasSpace(c) && (!this.useAMR || c.to.type === 'sink' || c.to.ins.every((x) => !x.items.length)); }
  frontReady(c) { return c.items.length && c.items[0].s >= c.len - 1e-6; }
  updateConveyor(c, dt) {
    const it = c.items, hz = this.useAMR && this.openHazards().length;
    for (let i = 0; i < it.length; i++) {
      let lim = i === 0 ? c.len : it[i - 1].s - c.spacing;
      // 맨 앞 AMR: 앞 AMR이 셀 안으로 다 들어가기 전(진입 중 정비·고장으로 멈춤 등)에는 그 AMR과 간격을 둔다 — 경로 끝까지 오면 입구에서 겹친다
      if (i === 0 && this.useAMR && c.to.item && c.to.itemFrom === c.path[c.path.length - 1]) {
        const st = c.to, d = this.entryK(st) * Math.hypot(st.x - st.itemFrom.x, st.z - st.itemFrom.z);
        if (d < c.spacing) lim = c.len - (c.spacing - d);
      }
      // 운반 AMR(라인 위 고정 경로): 앞 2.5m에 현장 이벤트가 있으면 그 앞에서 정지 — 해결되면 이어서 간다 (처음 마주친 AMR이 상위 보고)
      if (hz) {
        const who = it[i].item.carrier?.id ?? `대상물 #${it[i].item.id}`;
        let stopAt = null;
        for (let d = 0.3; d <= 2.5 && it[i].s + d <= c.len + 1e-6 && stopAt == null; d += 0.25) { const p = pointAt(c.path, it[i].s + d); const ev = this.hazardAt(p.x, p.z, 0.55); if (ev) { stopAt = it[i].s; this.reportHazard(who, ev, 'wait'); } }
        if (stopAt != null) { lim = Math.min(lim, stopAt); it[i].hzWait = true; it[i].hzEv = this.hazardAt(pointAt(c.path, Math.min(c.len, it[i].s + 1)).x, pointAt(c.path, Math.min(c.len, it[i].s + 1)).z, 2.6) ?? it[i].hzEv; }
        else if (it[i].hzWait) { it[i].hzWait = false; this.hazardResumed(who); }
      }
      it[i].s = Math.min(it[i].s + c.speed * dt, Math.max(lim, it[i].s));
    }
  }

  // ── 진로 위 현장 이벤트 (해결 전): 이동체는 우회하거나 정지 대기하고, 처음 마주친 이동체가 오케스트레이터에 보고한다 ─────────────────
  openHazards() { return (this.fieldEvents ?? []).filter((e) => !e.cleared); }
  hazardAt(x, z, pad = 0) { for (const ev of this.openHazards()) if (Math.hypot(x - ev.x, z - ev.z) < (FIELD_EVENTS[ev.type]?.radius ?? 1.2) + pad) return ev; return null; }
  reportHazard(who, ev, mode) {
    (ev.affected ??= new Map());
    if (ev.affected.get(who) === mode) return;
    const first = !ev.affected.size; ev.affected.set(who, mode);
    if (!ev.detected) this.detectFieldEvent(ev, who, 0.88, this.movers.some((m) => m.id === who) ? { type: 'mover', id: who } : null);   // 진로 센서·카메라로 처음 발견 → 인시던트 열림
    const inc = ev.inc ?? this.orch.find(`ev:${ev.id}`), L = FIELD_EVENTS[ev.type]?.label ?? '현장 이벤트';
    const text = `${who} 진로에 ${L} — ${mode === 'detour' ? '우회 경로로 돌아감' : '해결될 때까지 정지 대기'}`;
    if (inc?.status === 'open') ev.reported = (ev.reported ?? 0) + 1;
    if (inc) this.orch.step(inc, 'field', 'report', `${text} (상위 보고${first ? '' : ` · 영향 ${ev.affected.size}대`})`);
    this.log('warn', `진로 이벤트 · ${who}`, { obs: `${L} · x ${ev.x.toFixed(1)}, z ${ev.z.toFixed(1)}`, act: mode === 'detour' ? '우회' : '정지 대기 (해결 시 재개)' });
    this.stats.hazardReports = (this.stats.hazardReports ?? 0) + 1;
  }
  hazardResumed(who) { this.log('ok', `진로 정상화 · ${who}`, { act: '현장 이벤트 해결 확인 · 이동 재개' }); this.stats.hazardResumes = (this.stats.hazardResumes ?? 0) + 1; }
  hazardInvolved(m, ev) { return ev.responder === m.id || !!m.tool || !!m.scanning; }
  hazardOut = (m) => {
    if (m.state === 'line' || m.kind === 'carrier') return false;
    for (const ev of this.openHazards()) {
      const R = (FIELD_EVENTS[ev.type]?.radius ?? 1.2) + moverRadius(m) * 0.8, dx = m.x - ev.x, dz = m.z - ev.z, dd = Math.hypot(dx, dz);
      if (dd >= R || this.hazardInvolved(m, ev)) continue;
      const base = dd > 0.05 ? Math.atan2(dz, dx) : 0;
      for (const da of [0, 0.5, -0.5, 1, -1, 1.6, -1.6, Math.PI]) {
        const r = R + 0.4, esc = { x: ev.x + Math.cos(base + da) * r, z: ev.z + Math.sin(base + da) * r };
        if (!(esc.x > -50.2 && esc.x < BUILDING.x1 - 1.2 && esc.z > BUILDING.z0 + 1 && esc.z < BUILDING.z1 - 1) || inExtraZone(esc) || m.dockAt?.(esc, m) || m.wm?.()?.free(esc.x, esc.z) === false) continue;
        const aisle = m.loc?.aisle;
        m.steps.unshift({ go: { ...esc, aisle, name: '이벤트 반경 밖' }, via: [] }, { go: { x: m.x, z: m.z, aisle, name: m.loc?.name ?? '작업 자리' }, via: [] });
        this.reportHazard(m.id, ev, 'detour');
        return true;
      }
    }
    return false;
  };
  // 이동체: 앞 3m 경로가 해결 안 된 현장 이벤트 반경에 들면 — 우회 경로를 찾으면 돌아가고, 없으면 정지 대기(true)
  moverHazard = (m, st) => {
    const evs = this.openHazards();
    if (!evs.length) { if (m.hzWait) { m.hzWait = null; this.hazardResumed(m.id); } return false; }
    const R = (ev) => (FIELD_EVENTS[ev.type]?.radius ?? 1.2) + moverRadius(m) * 0.8;
    // 그 이벤트에 대응하러 가는 중(도구 챙긴 정비 휴머노이드·점검 사족보행)이면 피하지 않는다 — 목적지가 반경 안인 다른 일은 반경 밖에서 해결을 기다린다
    // 그 이벤트의 처리 담당은 어느 단계든(정비실로 도구를 가지러 가는 길이 이벤트 옆을 지나도) 기다리지 않는다 — 담당이 서 버리면 아무도 치우지 못한다
    const goingTo = (ev) => ev.responder === m.id || (this.hazardInvolved(m, ev) && Math.hypot(st.go.x - ev.x, st.go.z - ev.z) < R(ev) + 1.8);
    // 이미 반경 안(이벤트가 바로 옆에서 발생)이면 그 자리에서 기다리지 않고 반경 밖으로 먼저 빠져나온다
    if (m.hzEsc && m.path?.[0] === m.hzEsc) return false;
    m.hzEsc = null;
    const okPt = (p) => p.x > -50.2 && p.x < BUILDING.x1 - 1.2 && p.z > BUILDING.z0 + 1 && p.z < BUILDING.z1 - 1 && !inExtraZone(p) && !this.stations.some((s2) => Math.abs(p.x - s2.x) < 2.6 && Math.abs(p.z - (s2.z ?? 0)) < 2.6) && !m.dockAt?.(p, m) && (m.wm?.()?.free(p.x, p.z) ?? true);
    for (const ev of evs) {
      const dx = m.x - ev.x, dz = m.z - ev.z, dd = Math.hypot(dx, dz);
      if (goingTo(ev) || dd >= R(ev)) continue;
      const base = dd > 0.05 ? Math.atan2(dz, dx) : Math.atan2(-(m.z - (m.path?.[0]?.z ?? m.z)), m.x - (m.path?.[0]?.x ?? m.x) || 1);
      for (const da of [0, 0.5, -0.5, 1, -1, 1.6, -1.6, Math.PI]) {
        const r = R(ev) + 0.4, esc = { x: ev.x + Math.cos(base + da) * r, z: ev.z + Math.sin(base + da) * r };
        if (!okPt(esc)) continue;
        m.hzEsc = esc; m.path = [esc, ...(m.path ?? [])];
        this.reportHazard(m.id, ev, 'detour');
        return false;
      }
    }
    const pts = [{ x: m.x, z: m.z }, ...(m.path ?? [])];
    let hit = null, acc = 0;
    for (let k = 0; k + 1 < pts.length && acc < 3 && !hit; k++) {
      const a = pts[k], b = pts[k + 1], L = Math.hypot(b.x - a.x, b.z - a.z);
      for (let t = 0; t <= L && acc + t <= 3; t += 0.25) { const x = a.x + (b.x - a.x) * (t / (L || 1)), z = a.z + (b.z - a.z) * (t / (L || 1)); for (const ev of evs) if (!goingTo(ev) && Math.hypot(x - ev.x, z - ev.z) < R(ev)) { hit = { ev, k, dir: { x: (b.x - a.x) / (L || 1), z: (b.z - a.z) / (L || 1) } }; break; } if (hit) break; }
      acc += L;
    }
    if (!hit) { if (m.hzWait) { m.hzWait = null; this.hazardResumed(m.id); } return false; }
    const ev = hit.ev;
    if (m.hzWait?.ev === ev) {
      // 길 터 주기: 이벤트 처리 담당이 4m 안으로 다가오면 반경 가장자리에서 기다리던 이동체는 이벤트 반대쪽으로 2.6m 물러나 다시 기다린다 (한 번만)
      // — 가장자리에 여럿이 몰려 서면 담당이 현장에 닿지 못하고 주변을 맴돈다
      const rp = ev.responder && this.movers.find((o) => o.id === ev.responder), dx = m.x - ev.x, dz = m.z - ev.z, dd = Math.hypot(dx, dz) || 1;
      // 바로 바깥쪽 자리가 셀·도크 등으로 막혔으면 옆으로 돌린 방향·더 먼 거리도 찾아본다 · 담당이 이 이동체에 3초 넘게 막혀 있으면 한 번 더 비켜 준다 (지게차는 포크까지 6m 안)
      const stuck = rp && rp.blockedOn === m && rp.blockT > 3;
      if (rp && (m.hzBack !== ev.id || stuck) && Math.hypot(rp.x - m.x, rp.z - m.z) < (m.kind === 'forklift' ? 6 : 4) && dd < R(ev) + 2.2) {
        m.hzBack = ev.id; const a0 = Math.atan2(dz, dx);
        for (const [da, rr] of [[0, 2.6], [0.9, 2.6], [-0.9, 2.6], [0, 4], [1.6, 3], [-1.6, 3], [0.9, 4], [-0.9, 4]]) {
          const back = { x: ev.x + Math.cos(a0 + da) * (R(ev) + rr), z: ev.z + Math.sin(a0 + da) * (R(ev) + rr) };
          if (okPt(back) && Math.hypot(back.x - rp.x, back.z - rp.z) > 2) { m.hzEsc = back; m.path = [back, ...(m.path ?? [])]; return false; }
        }
      }
      return true;
    }
    // 우회: 이벤트 반경 밖 양옆 두 점(앞·뒤)으로 돌아 원래 길에 다시 오른다 — 셀·충전 도크·건물 밖이면 반대쪽, 둘 다 안 되면 대기
    if (m.kind !== 'carrier' || m.state === 'return') {
      m.hzTried ??= new Set();
      if (!m.hzTried.has(ev.id)) {
        m.hzTried.add(ev.id);
        const d = hit.dir, n = { x: -d.z, z: d.x }, r = R(ev) + 0.7, ok = okPt;
        for (const sg of [1, -1]) {
          const before = { x: ev.x - d.x * r + n.x * sg * r, z: ev.z - d.z * r + n.z * sg * r }, after = { x: ev.x + d.x * r + n.x * sg * r, z: ev.z + d.z * r + n.z * sg * r };
          if (!ok(before) || !ok(after)) continue;
          // 이벤트 반경 안에 있던 경유점은 버리고(목적지는 그대로) 우회 두 점을 앞에 넣는다
          // 이전 비켜서기 점(detour)은 버린다 — 이벤트 너머의 원래 경유점이 하나도 없으면(비켜서던 방향이 이벤트 쪽이었을 때) 우회하지 않고 원래 길로 돌아간다 (목적지로 대각선 직진하지 않게)
          const rest = (m.path ?? []).filter((p, i, arr) => i === arr.length - 1 || (!p.detour && Math.hypot(p.x - ev.x, p.z - ev.z) > R(ev) + 0.3));
          const ahead = rest.findIndex((p) => (p.x - ev.x) * d.x + (p.z - ev.z) * d.z > 0);
          if (ahead < 0 && rest.length > 1) { m.path = rest; m.hzTried.delete(ev.id); return false; }
          m.path = [before, after, ...(ahead >= 0 ? rest.slice(ahead) : rest.slice(-1))];
          this.reportHazard(m.id, ev, 'detour');
          return false;
        }
      }
    }
    m.hzWait = { ev }; this.reportHazard(m.id, ev, 'wait');
    return true;
  };

  wip() {
    let n = 0;
    for (const c of this.conveyors) n += c.items.length;
    for (const s of this.processing) if (s.item) n++;
    return n;
  }

  // ── 메인 스텝 ─────────────────────────────
  step(dt) {
    const m = this.mode;
    this.time += dt;
    this.updateSink(dt);
    for (let i = this.processing.length - 1; i >= 0; i--) this.updateStation(this.processing[i], dt);
    this.updateSource(dt);
    // 상위 명령: 전체 비상정지·보호정지면 라인 이동(AMR·컨베이어)과 이동로봇을 세우고, 안전 감속·속도 오버라이드는 이동 속도에 반영
    const K = this.cmd, halt = K.estopAll || K.pstopAll, mdt = halt ? 0 : dt * K.lineSpeed;
    this.checkZoneSupply();
    this.watchMaintenance();   // 고장·정비가 멈춰 있으면 그 이유를 인시던트 타임라인·로그·셀 정보 창에 남긴다
    K.update(dt);
    const F = this.fleet, amrDt = F?.amr.paused && this.useAMR ? 0 : mdt;   // AMR·AGV 관제 정지 (해당 차종만)
    if (amrDt > 0) {
      for (const c of this.conveyors) this.updateConveyor(c, amrDt);
      this.updateCarriers(amrDt);
    }
    this.assignTechs();
    if (mdt) this.assignZoneVehicles();
    for (const v of this.vehicles) {
      if (!mdt || (F?.hasAGV && F.agvHeld(v))) continue;
      v.update(mdt);
      if (m.batteryDrain) {
        if (v.moving) v.battery = Math.max(0, v.battery - m.batteryDrain * Math.pow(F?.agv.scale ?? 1, 1.5) * dt);   // 빠를수록 거리당 소모↑ (관제 배율^1.5)
        else if (!v.charging) v.battery = Math.max(0, v.battery - 0.01 * dt);
      }
    }
    // 출하: 트럭은 건물 밖이라 계속 움직이고, 지게차는 Zone 명령(정지·감속·대피)을 따른다
    this.yard.update(dt);
    this.vla?.update(dt);
    this.aios?.update(dt);
    this.dispatchDrones();
    for (const d of this.drones) d.update(dt);
    this.fleet?.sample(dt);   // AMR·AGV 실제 속도 측정
    this.inbound.update(dt);   // 입고 트럭도 건물 밖이라 계속 움직인다
    if (mdt > 0) for (const f of this.forklifts) { if (f.idle && !K.evac) (f.receiver ? planReceiver : planForklift)(this, f); f.update(mdt); }
    if (mdt > 0) {
      for (const t of this.techs) t.update(mdt);
      if (this.helpers.length) { this.assignHelpers(); this.assignKitHelpers(); }
      for (const h of this.helpers) h.update(mdt);
      for (const q of this.quads) {
        if (q.idle) this.planPatrol(q);
        q.update(mdt);
        if (!q.charging) q.battery = Math.max(0, q.battery - (q.moving ? QUAD_DRAIN.move : q.scanning ? QUAD_DRAIN.scan : QUAD_DRAIN.idle) * mdt);
      }
      this.updateBatteries(mdt);
      this.updateZoneCells(mdt);
    }
    for (const w of this.workers) {
      // 순찰 인원은 통로 바깥 보행로로 걷는다 (차량 차로를 쓰지 않음)
      if (w.patrol && w.idle) w.setTask('순찰', [{ go: w.patrol[0], via: [] }, { wait: 5 }, { go: w.patrol[1], via: [] }, { wait: 5 }]);
      w.update(dt);
    }
    this.net?.update(dt);
    this.fac?.update();
    this.cctvAgent?.update(dt);   // 피지컬AI: CCTV 에이전트 — 영상 감시·오케스트레이터 보고·이벤트 이력
    this.updateFieldEvents(dt, mdt);
    this.trace?.update(dt);
    this.serials?.update(dt);
    this.sensors?.tick(dt);
    this.fos?.update(dt);
    this.machmon?.tick(dt);
    this.washer?.tick(dt);
    this.cmm?.tick(dt);
    this.matl?.tick(dt);
    this.kit?.tick(dt);
    this.sps?.tick(dt);
    this.zkpi?.tick();
    this.orch.update();
    // 자재 공급이 재개되면 공급 차질 인시던트를 닫는다
    const sup = this.orch.find('supply');
    // 차질 중 재고가 바닥나면 라인 정지를 기록하고, 출고 재개 후 자재가 투입구에 도착해야 인시던트를 닫는다
    if (sup) {
      if (this.supplyDisrupted && this.rawStock <= 0 && !sup.starved) { sup.starved = true; this.orch.step(sup, 'cell', 'report', '투입구 재고 소진 · 라인 자재 대기 (투입 중단)'); }
      if (!this.supplyDisrupted && !sup.resumed) { sup.resumed = true; this.orch.step(sup, 'exec', 'act', '창고 출고 재개 · 대기 AGV 자재 상차·운송'); }
      if (!this.supplyDisrupted && (this.rawStock > 0 || !sup.starved)) { this.orch.step(sup, 'exec', 'act', `자재 투입구 도착 · 투입 재개 (재고 ${this.rawStock}개)`); this.orch.close(sup, '공급 정상화 확인 · 인시던트 종료'); }
    }
    this.accountEnergy(dt);
    this.stats.wipInt += this.wip() * dt;
    this.impact.tick(dt);
    if (this.time - this.lastHist >= 20) {
      this.lastHist = this.time;
      const k = this.kpi();
      this.history.push({ t: this.time, out: k.out, uph: k.uphRecent, oee: k.OEE });
      if (this.history.length > 400) this.history.shift();
    }
  }

  updateSource(dt) {
    const src = this.stations[0], K = this.cmd;
    if (K.estopAll || K.pstopAll) { src.state = K.estopAll ? 'ESTOP' : 'PSTOP'; return; }
    if (this.releaseHold || K.feedHold) { src.state = 'HOLD'; return; }
    if (this.rawStock <= 0) { src.state = 'STARVED'; src.c.starved += dt; return; }
    this.releaseTimer += dt * K.lineSpeed;
    if (this.releaseTimer >= this.releaseInterval) {
      const car = this.useAMR ? this.carriers.find((c) => c.state === 'atSrc') : null;
      if (this.useAMR && !car) { src.state = 'NOAMR'; src.c.blocked += dt; return; }
      if (this.loaderGate && !this.loaderGate()) { src.state = 'BUSY'; return; }   // 투입 로봇셀(화면)이 자재를 지그에 내려놓은 뒤에 투입 — 헤드리스 시뮬레이션은 연결점이 없어 기다리지 않는다
      if (this.canSend(src.out)) {
        const product = this.mix ? this.nextProduct() : null;
        if (product) this.releasedBy[product]++;
        const item = { id: this.nextItemId++, defect: false, defectBy: null, product, carrier: car };
        if (car) { car.state = 'line'; car.steps = []; car.task = '운반'; }
        this.trace?.release(item, car);   // 제품 시리얼·계보 시작
        src.out.items.push({ item, s: 0 });
        this.rawStock--; this.releaseTimer = 0; this.stats.released++;
        src.state = 'BUSY';
      } else { src.state = 'BLOCKED'; src.c.blocked += dt; }
    } else src.state = 'BUSY';
  }

  updateSink(dt) {
    const sink = this.stations[this.stations.length - 1];
    if (this.cmd?.estopAll || this.cmd?.pstopAll) return;   // 비상·보호정지 중에는 적재 로봇 집기도 멈춘다 (시작한 집기는 재개 후 이어서)
    const c = sink.in;
    // 구분 적재장: 제품별 구역이 가득 차면 그 제품만 막힌다
    const head = c.items[0]?.item;
    if (this.zone ? head && !head.scrap && this.fgBy[head.product] >= FG_ZONE_CAP : this.fgStock >= FG_CAP) { sink.state = 'FULL'; sink.c.blocked += dt; return; }
    // 하역 위치에 앞서 내린 AMR이 아직 있으면 기다린다 (AMR끼리 겹치지 않게)
    const occupied = this.carriers.some((k) => k.state === 'return' && Math.hypot(k.x - sink.x, k.z - sink.z) < 1.7);
    if (this.frontReady(c) && !occupied && head?.scrap) {
      // 빈 AMR(불량품을 빼낸 AMR)도 가운데 정지 구간까지 들어간 뒤 그 자리에서 복귀한다 (입구로 되돌아갔다 다시 들어오지 않게)
      if (this.zone) { head.enterT = (head.enterT ?? 0) + dt; if (head.enterT < SINK_PICK.enter) { sink.state = 'BUSY'; return; } }
      const { item } = c.items.shift();
      this.releaseCarrier(item, sink.def);
    } else if (this.frontReady(c) && !occupied) {
      // 구분 적재장: 제품 쪽 적재 로봇이 AMR 위 박스를 집어 든 뒤에야 박스가 AMR에서 사라지고 AMR이 떠난다
      // (로봇 한 사이클 SINK_PICK.cycle초 — 앞 박스를 다 놓을 때까지 다음 집기는 기다림 · 집는 순간 = 사이클 시작 후 SINK_PICK.grab초)
      if (this.zone && head && !head.scrap) {
        const P = head.product, S = this.stats;
        if (head.pickT == null) {
          // AMR이 입구(경로 끝)에서 가운데 정지 구간까지 들어간 뒤에야 적재 로봇이 집기를 시작한다
          head.enterT = (head.enterT ?? 0) + dt;
          if (head.enterT < SINK_PICK.enter) { sink.state = 'BUSY'; sink.lastIn = this.time; return; }
          this.sinkFree ??= {};
          if (this.time < (this.sinkFree[P] ?? 0)) { sink.state = 'BUSY'; return; }
          head.pickT = 0; this.sinkFree[P] = this.time + SINK_PICK.cycle;
          S.pickStartBy ??= {}; S.pickStartBy[P] = (S.pickStartBy[P] ?? 0) + 1;
        }
        head.pickT += dt;
        if (head.pickT < SINK_PICK.grab) { sink.state = 'BUSY'; sink.lastIn = this.time; return; }
        S.grabBy ??= {}; S.grabBy[P] = (S.grabBy[P] ?? 0) + 1;
      }
      const { item } = c.items.shift();
      this.trace?.finish(item);
      if (item.defect) this.stats.escaped++; else { this.stats.good++; if (item.product) this.stats.goodBy[item.product] = (this.stats.goodBy[item.product] ?? 0) + 1; }
      if (item.product) this.fgBy[item.product]++;
      this.fac?.produced(item.product ?? 'doortrim');   // FAC: 생산 입고 (구분 적재장에 들어온 수량 — 유출 불량 포함)
      this.releaseCarrier(item, sink.def);
      this.fgStock++;
      sink.c.processed++;
      sink.lastIn = this.time;
    }
    sink.state = this.time - (sink.lastIn ?? -99) < 12 ? 'BUSY' : 'IDLE';
  }

  hazard(st) {
    return 0.00008 + 0.02 * Math.pow(Math.max(0, (60 - st.health) / 60), 2);
  }

  // ── 분류·포장 게이트 (혼류) ─────────────────
  // 셀 입구의 게이트가 들어오는 대상물을 비전·ID로 판별해 결정을 내리고, 그 결정에 맞는 로봇이 주 작업을 맡는다.
  // 분류셀: 도어트림/e-axle 판별 → 해당 제품 라인으로 분기 + 그 제품 쪽 로봇이 제품별 부품 키팅, 반대쪽 로봇은 작업물 고정·ID 태그
  // 포장셀: 도어트림 → 트레이 포장 / e-axle → 크레이트 포장 — 그 포장재 매거진 쪽 로봇이 포장, 반대쪽 로봇은 고정·라벨
  // 로봇 쪽: 도어트림 = +z(홀수 번째 로봇), e-axle = −z(짝수 번째 로봇). 같은 쪽 로봇이 없으면 첫 로봇이 맡는다
  gateDecide(st) {
    if (st.def.type !== 'sort' && st.def.type !== 'pack') return;
    const it = st.item, n = st.def.robot?.count ?? 0, all = [...Array(n).keys()];
    if (!it.product || it.scrap) {
      st.gate = { id: it.id, product: null, t: this.time, text: it.scrap ? '빈 AMR — 작업 없이 통과' : '판별 완료', lead: it.scrap ? [] : all, role: null };
      return;
    }
    const side = it.product === 'doortrim' ? 1 : -1, P = ZONE_PRODUCTS[it.product]?.label ?? it.product;
    let lead = all.filter((i) => (i % 2 ? 1 : -1) === side);
    if (!lead.length) lead = n ? [0] : [];
    const sort = st.def.type === 'sort', tray = it.product === 'doortrim';
    st.gate = {
      id: it.id, product: it.product, t: this.time, lead,
      text: sort ? `${P} → ${P} 라인 · ${P} 키트` : `${P} → ${tray ? '트레이' : '크레이트'} 포장`,
      role: sort ? { lead: `${P} 키트 4개를 AMR 키트 포켓에 옮겨 담기`, support: `대기 — 다른 제품 담당 (${P}는 맡지 않음)` } : this.zone ? { lead: `${P} ${tray ? '트레이 박스' : '폴딩 크레이트'} 포장 (상자 펴기 → 제품 넣기 → 뚜껑 · 라벨 → AMR에)`, support: `대기 — 다른 제품 담당 (${P}는 맡지 않음)` } : { lead: `${P} ${tray ? '트레이' : '크레이트'} 포장`, support: '작업물 고정 · 라벨' },
    };
    st.gateCount ??= {}; st.gateCount[it.product] = (st.gateCount[it.product] ?? 0) + 1;
    // 결정 기록 (FacOS 셀·게이트 화면): 최근 40건 + 로봇별 주 작업 횟수
    st.leadCount ??= {}; for (const i of lead) { const u = st.robotUids?.[i] ?? `#${i + 1}`; st.leadCount[u] = (st.leadCount[u] ?? 0) + 1; }
    (st.gateLog ??= []).push({ t: this.time, item: it.id, product: it.product, text: st.gate.text, lead: lead.map((i) => st.robotUids?.[i] ?? `#${i + 1}`) });
    if (st.gateLog.length > 40) st.gateLog.shift();
  }
  // 게이트 결정에서 이 로봇이 주 작업을 맡는가 (게이트가 없는 셀은 모두 주 작업)
  // 게이트 결정의 주 작업 로봇 가운데 첫 로봇 (부품분류셀에서 키트를 AMR에 옮겨 싣는 로봇)
  isLeadFirst(st) { return !st.gate || !st.item || st.gate.id !== st.item.id ? 0 : st.gate.lead[0] ?? 0; }
  isLead(st, i) { return !st.gate || !st.item || st.gate.id !== st.item.id || st.gate.lead.includes(i); }

  // ── AMMR: 대상물마다 부품 선반에서 부품을 가져와 작업 ─────────────────
  // 작업 사이클 앞부분에 선반 쪽으로 회전 → 주행 → 양팔 피킹 → 셀 쪽으로 회전 → 복귀 주행, 이어서 분류·조립·체결·포장.
  // 사이클 시간 안에 왕복이 들어 있어 처리량은 그대로이고, 부품은 대상물 하나에 한 세트씩 선반 재고에서 빠진다.
  // AMR·휴머노이드·AMMR 배터리: 움직이거나 작업하면 줄고, 대기 자리(충전 접점·무선 충전)에서는 찬다 (작업 흐름은 바꾸지 않는다)
  updateBatteries(dt) {
    const B = BATTERY, clamp = (v) => Math.max(0, Math.min(100, v));
    for (const c of this.carriers) {
      c.chgNow = !c.moving && (['park', 'atSrc', 'line'].includes(c.state) || c.qk != null);   // 정차 위치마다 무선 충전 코일 (투입 진입 대기 자리 포함)
      c.battery = clamp(c.battery + (c.chgNow ? B.carrier.rate : -(c.moving ? B.carrier.move * Math.pow(this.fleet?.amr.scale ?? 1, 1.5) : B.carrier.idle)) * dt);   // 빠를수록 거리당 소모↑ (관제 배율^1.5)
    }
    for (const h of [...this.helpers, ...this.techs.filter((t) => t.kind === 'humanoid')]) {
      h.chgNow = (h.idle || h.swapping) && !h.moving && Math.hypot(h.x - h.home.x, h.z - h.home.z) < 0.4;
      if (h.chgNow && h.home.heading != null) h.heading = h.home.heading;   // 대기 = 충전 도크에 등을 대고 통로 쪽을 본다
      // 교체식 배터리: 할 일이 없을 때 30% 아래면 대기 구역으로 가서 팩을 교체한다
      if (h.idle && h.battery < B.humanoid.low && !h.swapping && !this.cmd?.evac) h.setTask('배터리 팩 교체', [{ go: h.home }, { do: () => { h.swapping = true; } }, { wait: B.humanoid.swap, done: () => { h.battery = 100; h.swapping = false; h.swaps = (h.swaps ?? 0) + 1; } }]);
      h.battery = clamp(h.battery + (h.chgNow ? B.humanoid.rate : -(h.moving ? B.humanoid.move : h.task ? B.humanoid.work : B.humanoid.idle)) * dt);
    }
    for (const st of this.processing) for (const u of st.ammr ?? []) {
      const docked = u.phase === 'work', drive = !docked && u.phase !== 'pick';   // pick: 작업 위치 밖에 서서 팔만 쓴다 (주행 소모 없음 · 충전 접점 밖)
      u.chgNow = docked;   // 작업 위치에 도킹해 있으면 접점 충전 (작업 소모보다 조금 많이)
      u.battery = clamp((u.battery ?? 100) + (drive ? -B.ammr.drive : docked ? B.ammr.rate - (st.state === 'BUSY' ? B.ammr.work : 0) : -B.ammr.work) * dt);
    }
  }
  updateAMMR(st) {
    if (this.zone && st.id === 'SORT' && this.sps?.on) return this.updateSortAMMR(st);
    if (this.zone && st.id === 'PACK') return this.updatePackAMMR(st);
    const work = st.item && !st.item.scrap && !st.done && ['BUSY', 'DOWN', 'MAINT', 'ESTOP', 'PSTOP', 'CHECK', 'CSTOP'].includes(st.state);
    for (const u of st.ammr) {
      if (!work || !this.isLead(st, u.i)) { if (!st.item || st.done || work) { u.phase = 'work'; u.pos = 0; u.turn = 0; u.carry = false; } continue; }   // 보조 역할은 자리에서 작업물 고정
      const q = Math.min(1, Math.max(0, (st.progress - u.i * 0.02) / (1 - u.i * 0.02)));   // 로봇마다 조금씩 어긋나게
      const seg = (a, b) => Math.min(1, Math.max(0, (q - a) / (b - a)));
      if (q < AMMR_FETCH.turnOut) { u.phase = 'turnOut'; u.turn = seg(0, AMMR_FETCH.turnOut); u.pos = 0; }
      else if (q < AMMR_FETCH.driveOut) { u.phase = 'driveOut'; u.turn = 1; u.pos = seg(AMMR_FETCH.turnOut, AMMR_FETCH.driveOut); }
      else if (q < AMMR_FETCH.pick) { u.phase = 'pick'; u.turn = 1; u.pos = 1; if (q > (AMMR_FETCH.driveOut + AMMR_FETCH.pick) / 2) u.carry = true; }
      else if (q < AMMR_FETCH.turnIn) { u.phase = 'turnIn'; u.turn = 1 - seg(AMMR_FETCH.pick, AMMR_FETCH.turnIn); u.pos = 1; u.carry = true; }
      else if (q < AMMR_FETCH.driveIn) { u.phase = 'driveIn'; u.turn = 0; u.pos = 1 - seg(AMMR_FETCH.turnIn, AMMR_FETCH.driveIn); u.carry = true; }
      else { u.phase = 'work'; u.turn = 0; u.pos = 0; u.carry = q < AMMR_FETCH.place; }
      if (u.phase === 'pick' && u.lastItem !== st.item.id) { u.lastItem = st.item.id; u.trips++; }
    }
  }

  // 부품분류셀 AMMR: 그 제품 쪽 로봇만 키트를 가져와 옮겨 싣는다 (js/sps.js SORT_AMMR — 화면 factory.js sortAMMR과 같은 구간) · 다른 로봇은 대기 자리에서 쉼
  updateSortAMMR(st) {
    const work = st.item && !st.item.scrap && !st.done && ['BUSY', 'DOWN', 'MAINT', 'ESTOP', 'PSTOP', 'CHECK', 'CSTOP'].includes(st.state), A = SORT_AMMR, p = st.progress ?? 0;
    const k = (w) => Math.min(1, Math.max(0, (p - w[0]) / (w[1] - w[0])));
    for (const u of st.ammr) {
      if (!work || !this.isLead(st, u.i) || u.i !== this.isLeadFirst(st)) { if (!st.item || st.done || work) { u.phase = 'work'; u.pos = 0; u.turn = 0; u.carry = false; } continue; }
      if (p < A.turnOut[0]) { u.phase = 'work'; u.turn = 0; u.pos = 0; }
      else if (p < A.turnOut[1]) { u.phase = 'turnOut'; u.turn = k(A.turnOut); u.pos = 0; }
      else if (p < A.driveOut[1]) { u.phase = 'driveOut'; u.turn = 1; u.pos = k(A.driveOut); }
      else if (p < A.pick[1]) { u.phase = 'pick'; u.turn = 1; u.pos = 1; }
      else if (p < A.turnIn[1]) { u.phase = 'turnIn'; u.turn = 1 - k(A.turnIn); u.pos = 1; }
      else if (p < A.driveIn[1]) { u.phase = 'driveIn'; u.turn = 0; u.pos = 1 - k(A.driveIn); }
      else { u.phase = 'work'; u.turn = 0; u.pos = 0; }
      u.carry = p >= A.pick[0] + (A.pick[1] - A.pick[0]) * 0.4 && p < A.place[1];
      if (u.phase === 'pick' && u.lastItem !== st.item.id) { u.lastItem = st.item.id; u.trips++; }
    }
  }

  // 검사·포장셀 AMMR: 그 제품 쪽 로봇만 포장한다 (js/pack.js PACK_AMMR — 화면 factory.js packAMMR과 같은 구간) · 다른 로봇은 대기 자리
  updatePackAMMR(st) {
    const work = st.item && !st.item.scrap && !st.done && ['BUSY', 'DOWN', 'MAINT', 'ESTOP', 'PSTOP', 'CHECK', 'CSTOP'].includes(st.state), A = PACK_AMMR, E = PACK_EV.ammr, p = st.progress ?? 0;
    const inW = (w) => p >= w[0] && p < w[1];
    for (const u of st.ammr) {
      if (u.side < 0) { u.phase = 'work'; u.carry = false; continue; }   // e-axle 쪽은 고가반 6축 (AMMR 없음 — 화면 factory.js placeRobots)
      if (!work || !this.isLead(st, u.i) || u.i !== this.isLeadFirst(st)) { if (!st.item || st.done || work) { u.phase = 'work'; u.pos = 0; u.turn = 0; u.carry = false; } continue; }
      u.phase = inW(A.turnOut) || inW(A.turnOut2) ? 'turnOut' : inW(A.driveOut) ? 'driveOut' : inW(A.box) || inW(A.drop) || inW(A.lid) || inW(A.label) || inW(A.pickBox) ? 'pick' : inW(A.turnIn) || inW(A.turnIn2) ? 'turnIn' : inW(A.driveIn) || inW(A.driveIn2) ? 'driveIn' : 'work';
      u.carry = (p >= E.boxGrab && p < E.boxSet) || (p >= E.prodGrab && p < E.prodSet) || (p >= E.lidGrab && p < E.lidSet) || (p >= E.packGrab && p < E.packSet);
      if (u.phase === 'pick' && u.lastItem !== st.item.id) { u.lastItem = st.item.id; u.trips++; }
    }
  }

  updateStation(st, dt) {
    const m = this.mode;
    // 상위 명령으로 멈춘 셀 (비상정지·자가진단·보호정지): 작업물·로봇 자세를 그대로 두고 정지. 고장 수리·현장 정비는 계속
    const gate = this.cmd.stationGate(st);
    if (gate && st.state !== 'DOWN' && !(st.state === 'MAINT' && st.techOnSite)) {
      st.state = gate; st.c.stop = (st.c.stop ?? 0) + dt; st.ema += (0 - st.ema) * Math.min(1, dt / 90); return;
    }
    if (st.state === 'DOWN' || st.state === 'MAINT') {
      if (st.state === 'DOWN') st.c.down += dt; else st.c.maint += dt;
      if (st.techOnSite && !this.cmd.locked(st)) {   // 비상정지 중에는 수리도 멈춘다
        st.repairRemaining -= dt;
        if (st.repairRemaining <= 0) this.finishRepair(st);
      }
      st.ema += (0 - st.ema) * Math.min(1, dt / 90);
      return;
    }
    if (st.parts === 0 && !st.item && st.ammr) this.rackEmpty(st);
    if (st.parts === 0 && !st.item) { st.state = 'NOPARTS'; st.c.starved += dt; st.starvedFor += dt; st.ema += (0 - st.ema) * Math.min(1, dt / 90); return; }
    let inC = null;
    // AMR 운반: 앞서 나간 AMR이 셀 중앙에서 충분히(AMR 간격 이상) 빠져나간 뒤에 다음 AMR을 받는다
    // 컨베이어(레거시): 다음 대상물이 셀 중앙까지 들어오는(entryTime) 동안 나간 대상물이 간격만큼 멀어지도록 — 바로 받으면 셀 출구에서 둘이 겹친다
    // AMR: 셀 앞(ZONE_WAIT) 대기 AMR이 셀 중앙까지 들어오는 동안 나가는 AMR은 그만큼 더 멀어진다 — 나간 AMR이 0.6m 빠지면 들어오기 시작해도 중앙 도착 때 간격(2m + 0.4) 이상
    const cleared = Object.values(st.outs).every((c) => !c.items.length || c.items[c.items.length - 1].s >= (this.useAMR ? Math.max(0.6, c.spacing + 0.4 - c.speed * this.entryTime * ZONE_WAIT / 2) : c.spacing - c.speed * this.entryTime));
    const cycleStop = st.cmd?.hold === 'cycle';   // 사이클 정지: 하던 작업만 마치고 새 작업은 받지 않는다
    if (!st.item && cleared && !cycleStop) for (const c of st.ins) if (this.frontReady(c) && (!inC || c.items[0].item.id < inC.items[0].item.id)) inC = c;
    if (inC) {
      const e = inC.items.shift();
      st.itemFrom = inC.path[inC.path.length - 1];   // 들어온 경로의 끝점 (합류 대기 차로는 중심선에서 비켜 있음)
      st.item = e.item; st.progress = 0; st.done = false; st.itemT = 0;
      this.gateDecide(st);
      this.trace?.enter(st, st.item);   // 제품 계보: 셀 투입 순간 설비·로봇·AMR·환경
      // 체결·압입 셀: 로봇마다 이번 대상물에 체결할 점 수(2~4, 대상물 번호로 정함 — 난수 흐름을 바꾸지 않는다) · 사이클은 가장 많은 로봇 기준
      const F = st.def.fasten;
      const seed = Math.abs(Number(String(st.item.id).replace(/\D/g, '')) || 0), R = F ? F.max - F.min + 1 : 1;
      st.fastenPts = F && !st.item.scrap ? Array.from({ length: Math.max(1, st.def.robot?.count ?? 1) }, (_, i) => F.min + (seed * 7 + i * 2) % R) : null;
      const nominal = st.fastenPts ? fastenT(F, st.fastenPts) * (st.def.fastenK ?? 1) : st.def.cycleBy?.[st.item.product] ?? st.def.cycle;   // 정밀조립: 실제 작업 시간 (line.js ZONE_T — 체결 점 수 · 제품마다)
      const base = nominal * m.cycleMul * st.speedMul * (this.vla?.cycleFactor(st) ?? 1) * (this.trace?.cycleFactor(st) ?? 1);   // 배포된 VLA 모델 버전만큼 사이클 단축 · 환경 인터록 정책(공정 보상)
      st.cycleTime = st.item.scrap ? 0.5 : Math.max(base * 0.6, base * (1 + m.cycleVar * gauss(this.rand)));
      if (st.def.type === 'pack' && !st.item.scrap && this.serials) st.cycleTime += this.serials.plan(st.item);
      if (this.sps && !st.item.scrap) st.cycleTime += this.sps.plan(st, st.item);   // 서열 키팅: 버퍼가 비면 키트를 기다림 · 조립셀에서 키트 오류 발견 · 라인사이드 공용 부품 결품   // 검사·포장셀: QR 라벨 판독 실패 → 재부착 시간만 더한다 (첫 라벨은 포장과 병렬)
    }
    if (!st.item && cycleStop) { st.state = 'CSTOP'; st.c.stop = (st.c.stop ?? 0) + dt; }
    else if (!st.item) {
      st.state = 'STARVED'; st.c.starved += dt; st.starvedFor += dt;
    } else {
      st.starvedFor = 0; st.itemT += dt;
      if (!st.done) {
        st.state = 'BUSY'; st.c.busy += dt; st.powerSave = false;
        st.progress += (dt / st.cycleTime) * this.cmd.speedOf(st);
        if (this.rand() < this.hazard(st) * dt) { this.fail(st); return; }
        if (st.progress >= 1) { st.progress = 1; st.done = true; this.completeCycle(st); }
      }
      if (st.done && st.item) {
        const out = this.outFor(st, st.item);
        // 분기 셀(부품분류)은 출구 구간을 여러 연결이 함께 쓰므로, 모든 출구 앞이 비었을 때만 내보낸다
        if (this.canSend(out) && Object.values(st.outs).every((c) => this.hasSpace(c))) {
          out.items.push({ item: st.item, s: 0 });
          st.item = null; st.done = false; st.state = 'IDLE';
        } else { st.state = 'BLOCKED'; st.c.blocked += dt; }
      }
    }
    if (st.ammr) this.updateAMMR(st);
    st.ema += ((st.state === 'BUSY' ? 1 : 0) - st.ema) * Math.min(1, dt / 90);
  }

  // AMMR 셀 부품 선반이 비었을 때: 경고 + 오케스트레이터 인시던트 (보충 휴머노이드가 채우면 닫힌다)
  rackEmpty(st) {
    const o = this.orch;
    if (o.find(`rack:${st.id}`)) return;
    this.log('warn', `${st.name} 부품 선반 재고 없음`, { obs: 'AMMR이 가져갈 부품이 없음 — 보충 대기', act: st.partsReq ? '보충 휴머노이드 배정됨' : '보충 요청' });
    const inc = o.open('parts', `rack:${st.id}`, `${st.name} 부품 선반 결품`, `${st.name} AMMR`, { where: { x: st.x, z: st.z } });
    o.step(inc, 'field', 'detect', 'AMMR 선반 카메라: 선반 재고 0 감지');
    o.step(inc, 'cell', 'self', '셀 자체 조치: 새 대상물 받지 않음 · 선반 앞 대기');
    o.later(0.5, () => o.step(inc, 'cell', 'report', '상위 보고: 선반 보충 필요'));
    o.later(o.latency, () => { o.step(inc, 'orch', 'decide', `판단(${o.nameOf(inc)}): 선반 보충 우선 배정`); o.step(inc, 'orch', 'command', '명령: 부품 보충 휴머노이드 선반 보충'); });
  }

  completeCycle(st) {
    const m = this.mode, it = st.item;
    if (it.scrap) return;   // 빈 AMR(불량 배출 후)은 작업 없이 통과
    st.c.processed++;
    this.sps?.done(st, it);   // 키트를 AMR 키트 포켓에 실음 · 조립셀 키트 소진 · 라인사이드 공용 부품 소모
    if (st.parts != null) {   // 대상물 하나에 부품 한 세트 (AMMR 셀은 로봇이 선반에서 가져간 만큼)
      st.parts = Math.max(0, st.parts - 1);
      if (st.parts <= m.partsReorder && !st.partsReq) { st.partsReq = { st, helper: null }; this.partsReq.push(st.partsReq); }
    }
    const wear = st.def.wear * m.wearMul * (st.speedMul < 1 ? 1.3 : 1) * ((st.cmd?.override ?? 1) > 1 ? 1.4 : 1) * (0.6 + this.rand() * 0.8);
    st.health = Math.max(0, st.health - wear);
    st.drift += this.rand() * 0.008 * m.wearMul;
    if (st.def.inspect) {
      it.inspected = true;
      if (it.defect && this.rand() < m.catchRate) {
        st.c.defects++;
        this.stats.rejected++;
        this.trace?.inspect(st, it, 'NG');   // 불량 판정 → 불량 사례 · AI 원인 분석 · 8D CAPA
        this.emit('reject', { item: { ...it, carrier: null }, st });
        if (it.carrier) {
          // AMR 운반: 불량품만 배출함으로 빼고, 빈 AMR은 정상 경로로 적재장까지 가서 복귀 흐름에 합류한다
          it.scrap = true; it.defect = false;
          return;
        }
        st.item = null; st.done = false;
        return;
      }
      this.trace?.inspect(st, it, it.defect ? 'MISS' : 'OK');
    } else {
      const p = (m.defectBase / 4) * (st.def.defectMul ?? 1) * (1 + (100 - st.health) / 50) * (1 + st.drift * 1.5) * (this.vla?.defectFactor(st) ?? 1) * (this.trace?.envMul(st) ?? 1);   // 환경 이상(공정별 민감 요인)도 불량 확률에
      const made = !it.defect && (st.forceDefect > 0 ? (st.forceDefect--, true) : this.rand() < p);   // forceDefect: 안내 시나리오(주리 품질 관리)가 공정 편차와 함께 건 「다음 N개 불량」 — 없으면 난수 흐름 그대로
      if (made) { it.defect = true; it.defectBy = st.id; st.c.defects++; }
      if (st.def.type === 'pack') { const u = this.serials?.issue(it, { cell: st.id, name: st.name }); if (u) st.lastMark = { t: this.time, id: u.serial, grade: u.mark?.grade }; }   // 검사·포장셀 최종 외관·라벨 검사 합격 → 제품 시리얼 발행 · QR 라벨 부착 · 판독 검증
      this.trace?.done(st, it, made, p);
    }
    if (st.def.effect === 'sort') it.sorted = true;
    else if (st.def.effect === 'press') it.pressed = true;
    else if (st.def.effect === 'fasten') it.fastened = true;
    else if (st.def.effect === 'machine') it.machined = true;
    else if (st.def.effect === 'assemble') it.assembled = true;
    else if (st.def.effect === 'paint') it.painted = true;
    else if (st.def.effect === 'pack') it.packed = true;
  }

  fail(st) {
    const m = this.mode;
    st.state = 'DOWN';
    st.repairRemaining = st.repairTotal = m.repairTime * (0.7 + (st.zone ? this.zrand : this.rand)() * 0.6);
    st.c.fails++;
    if (st.zone) this.stats.zoneFailures = (this.stats.zoneFailures ?? 0) + 1; else this.stats.failures++;   // 확장 Zone 고장은 정밀조립Zone 실적(KPI)과 따로 센다
    // 인시던트: 현장 감지 → 셀 자체 조치 → 상위 보고 → (판단 지연 후) 판단·명령 → 정비 출동
    const o = this.orch, who = m.techKind === 'humanoid' ? '정비 휴머노이드' : '정비원';
    const inc = o.open('equipment', `fail:${st.id}`, `${st.name} 설비 고장`, st.name, { where: { x: st.x, z: st.z } });
    o.step(inc, 'field', 'detect', m.agentActive ? `IoT 알람 — 건강도 ${st.health.toFixed(0)}%, 진동·전류 이상, 가동 정지` : (m.andon ? `설비 정지 — 안돈 알람 자동 호출 (경광등·호출 버저, 반장 확인까지 약 ${m.alarmDelay}초)` : `설비 정지 — 작업자가 이상을 발견하기까지 약 ${m.alarmDelay}초`));
    o.step(inc, 'cell', 'self', m.agentActive ? '셀 자체 조치: 비상 정지 · 작업물 보류 · 자가 진단 → 재가동 불가' : '셀 자체 조치 없음 (수동 설비)');
    const pending = !!st.request;
    if (pending) { st.request.kind = 'repair'; this.fac?.maintenance(st, 'repair'); }
    else if (!m.agentActive) this.requestTech(st, 'repair', m.alarmDelay + 5);   // 레거시: 발견 지연 → 반장 판단 후 정비반 호출
    o.later(m.agentActive ? 0.5 : m.alarmDelay, () => o.step(inc, 'cell', 'report', `${m.agentActive ? '상위 보고' : m.andon ? '안돈 → 반장 호출' : '작업자 → 반장 보고'}: 고장 · 예상 수리 ${Math.round(st.repairTotal)}초 · 하류 셀 자재대기 예상`));
    o.later(m.agentActive ? o.latency : m.alarmDelay + 5, () => {
      o.step(inc, 'orch', 'decide', `판단(${o.nameOf(inc)}): 영향 분석 — 긴급수리 우선, 대기 중 투입 조정`);
      o.step(inc, 'orch', 'command', pending ? `명령: 진행 중이던 정비를 긴급수리로 전환` : `명령: ${who} 긴급수리 출동`);
      if (m.agentActive && !st.request && st.state === 'DOWN') this.requestTech(st, 'repair', 0);
    });
    this.emit('fail', { st });
    if (m.agentActive) {
      this.log('alert', `${st.name} 돌발 고장`, {
        obs: `IoT 알람 수신 — 건강도 ${st.health.toFixed(0)}%, 가동 정지`,
        act: `${m.techKind === 'humanoid' ? '정비 휴머노이드' : '정비원'} 즉시 호출 (예상 수리 ${Math.round(st.repairTotal)}초)`,
      });
    } else {
      this.log('alert', `${st.name} 설비 정지`, {
        obs: m.andon ? `안돈 알람 자동 호출 — 반장 확인까지 약 ${m.alarmDelay}초` : `작업자가 이상을 발견하기까지 약 ${m.alarmDelay}초 지연`,
        act: `정비반 호출 (사후보전, 예상 수리 ${Math.round(st.repairTotal)}초)`,
      });
    }
  }

  injectFault(st) {
    if (!st || !st.def.cycle || st.state === 'DOWN') return false;
    if (st.state === 'MAINT') return false;
    this.fail(st);
    return true;
  }

  requestTech(st, kind, delay = 0) {
    if (st.request) { if (st.request.kind !== kind) this.fos?.validate(st, kind, false, `거부 — ${MAINT_KO[st.request.kind] ?? '정비'} 진행·대기 중`); return false; }
    if (kind !== 'repair' && this.cmd.stationGate(st)) { this.fos?.validate(st, kind, false, '거부 — 현장 명령으로 정지 중 (인터록)'); return false; }   // 명령으로 멈춘 셀에는 정비·보정을 새로 걸지 않는다 (수리 요청은 접수)
    this.fos?.validate(st, kind, true);   // 셀 OCS 명령 검증 (정밀조립 셀)
    st.request = { st, kind, readyAt: this.time + delay, tech: null };
    this.requests.push(st.request);
    this.fac?.maintenance(st, kind);   // FAC: 정비요청 (긴급 / 예방)
    return true;
  }

  selfCalibrate(st) {
    if (st.request || st.state === 'DOWN' || st.state === 'MAINT' || this.cmd.stationGate(st)) { this.fos?.validate(st, 'selfcal', false, st.request ? '거부 — 정비·보정 진행·대기 중' : this.cmd.stationGate(st) ? '거부 — 현장 명령으로 정지 중 (인터록)' : '거부 — 복구(RECOVER) 중'); return false; }
    this.fos?.validate(st, 'selfcal', true);
    st.request = { st, kind: 'cal', self: true };
    const o = this.orch, inc = o.open('quality', `cal:${st.id}`, `${st.name} 공정 편차`, st.name, { cellResolved: true });
    o.step(inc, 'field', 'detect', `SPC 공정능력 Cpk 저하 감지 (드리프트 ${(st.drift * 100).toFixed(0)}%)`);
    o.step(inc, 'cell', 'self', '셀 자체 조치: 폐루프 자율 보정 (10초) — 상위 보고 불필요');
    st.state = 'MAINT'; st.maintKind = 'cal'; st.techOnSite = true;
    st.repairRemaining = st.repairTotal = 10;
    return true;
  }

  assignTechs() {
    // 우선순위 순: 긴급수리(P3) → 재보정·예지정비(P5). 화재·인명(P1) 대응 중에는 그 Zone의 예지정비·재보정을 보류해 정비 인력을 안전 대응에 남긴다 (다른 Zone은 그대로 배정)
    // 배정이 막히지 않게 (설비 정비 지연 방지):
    //  ① 일을 마치고 공구 반납·대기 자리로 돌아가는 인력도 바로 새 일에 배정 (배터리 교체 중 제외)
    //  ② 긴급수리에 비어 있는 인력이 없으면 예지정비·재보정을 하러 가는 중인 인력을 돌려 긴급수리부터 (그 정비 요청은 다시 대기열로 · 현장에서 정비 중이면 그대로)
    //  ③ 그래도 20초 넘게 아무도 없으면 다른 Zone 정비실의 비어 있는 인력을 지원으로 보낸다
    const KP = { repair: 3, cal: 5, pm: 5, filter: 5 }, zoneOf = (st) => st.zone ?? 'main';
    const p1Zones = new Set(this.orch.urgentOpen(1).map((i) => (i.where ? zoneAt(i.where.x, i.where.z, 0) : 'main')));
    const order = [...this.requests].sort((a, b) => KP[a.kind] - KP[b.kind] || a.readyAt - b.readyAt);
    const free = (t) => !t.outOfService && (t.idle || (!t.job && !t.swapping && t.task !== '배터리 팩 교체')) && (t.kind !== 'humanoid' || t.battery > 15);
    const near = (L, st) => L.sort((a, b) => Math.abs(a.x - st.x) + Math.abs(a.z - st.z) - (Math.abs(b.x - st.x) + Math.abs(b.z - st.z)))[0] ?? null;
    for (const req of order) {
      if (req.tech || this.time < req.readyAt) continue;
      const st = req.st, zk = zoneOf(st), inc = req.kind === 'repair' ? this.orch.find(`fail:${st.id}`) : null;
      if (KP[req.kind] >= 5 && p1Zones.has(zk)) { if (!req.deferred) { req.deferred = true; this.stats.deferred = (this.stats.deferred ?? 0) + 1; this.log('info', `${st.name} ${MAINT_KO[req.kind]} 보류`, { obs: 'P1 화재·인명 안전 대응 중 (같은 Zone)', act: '안전 확보 뒤 배정 (정비 인력 안전 대응 대기)' }); } continue; }
      req.waitFrom ??= this.time;
      const pool = this.techs.filter((t) => (t.zone ?? 'main') === zk);   // Zone마다 자기 정비실 인력이 맡는다
      let best = near(pool.filter(free), st), how = '';
      if (!best && req.kind === 'repair') {   // ② 예지정비·재보정을 하러 가는 중인 인력을 긴급수리로 돌린다
        const t = near(pool.filter((x) => x.job?.req && KP[x.job.req.kind] >= 5 && !x.job.req.st.techOnSite && (x.kind !== 'humanoid' || x.battery > 15)), st);
        if (t) {
          const old = t.job.req; old.tech = null; old.waitFrom = this.time; t.job = null; best = t;
          how = `${old.st.name} ${MAINT_KO[old.kind]}로 가던 ${t.id}를 긴급수리로 전환 (그 정비는 다시 대기열)`;
          this.stats.techPreempt = (this.stats.techPreempt ?? 0) + 1;
        }
      }
      let support = null;
      if (!best && this.time - req.waitFrom > (req.kind === 'repair' ? 20 : 60)) {   // ③ 다른 Zone 오케스트레이터에 정비 지원 요청 (긴급수리 20초 · 예지정비·재보정 60초 대기 뒤)
        const r = this.requestSupport(req, zk, inc, free, near);
        if (r) { best = r.tech; support = r; how = `${ZONE_LABEL[r.from]} 오케스트레이터 지원 승인 — ${best.id} 파견 (${ZONE_LABEL[zk]} 정비 인력 모두 작업 중 · ${Math.round(this.time - req.waitFrom)}초 대기)`; }
      }
      if (!best) continue;
      if (how) { this.log('act', `${st.name} 긴급수리 배정 조정`, { obs: '빈 정비 인력 없음', dec: '긴급수리(P3) 우선', act: how }); if (inc) this.orch.step(inc, 'orch', 'decide', `정비 배정 조정: ${how}`); }
      req.tech = best; best.job = { prio: KP[req.kind], st, req }; this.fac?.maintStart(st, best);
      if (req.kind === 'repair') this.orch.step(inc, 'exec', 'act', `${best.id} 배정 · 출동${req.waitFrom != null && this.time - req.waitFrom > 1 ? ` (배정 대기 ${Math.round(this.time - req.waitFrom)}초)` : ''}`);
      const kindLabel = MAINT_KO[req.kind];
      const T = toolSteps(this, best, req.kind, inc);
      best.support = support ? { from: support.from, to: zk, st } : null;
      const back = support ? [{ do: () => { best.support = null; this.log('ok', `${best.id} ${ZONE_LABEL[zk]} 지원 완료 · 복귀`, { obs: `${st.name} ${kindLabel} 완료`, act: `${ZONE_LABEL[support.from]} 정비실로 복귀` }); if (inc) this.orch.step(inc, 'orch', 'notify', `${ZONE_LABEL[support.from]} 오케스트레이터에 지원 완료 통보 — ${best.id} 복귀`); } }] : [];
      best.setTask(`${support ? `[${ZONE_LABEL[zk]} 지원] ` : ''}${kindLabel} → ${st.name} (${TOOL_KITS[req.kind].label})`, [
        ...T.take,
        { go: svcFor(st, req.kind) },
        { do: () => this.techArrive(req) },
        { until: () => !st.request || st.request !== req || req.tech !== best },   // 다른 인력에게 넘어간 요청이면 그만둔다
        { do: () => { if (best.job?.req === req) best.job = null; } },
        ...T.back,
        ...back,
        ...T.home(best.home),
      ]);
    }
  }
  // Zone 간 정비 지원: 요청 Zone 오케스트레이터 → 다른 Zone 오케스트레이터(가까운 Zone부터)에 지원 요청 — 받은 Zone은 자기 Zone 상황을 보고 승인·거절
  //  · 승인 조건: 비어 있는 정비 인력이 있고, 자기 Zone에 아직 배정 못 한 긴급수리가 없을 것 (예지정비·재보정 지원은 자기 Zone에 배정 못 한 정비 요청이 하나도 없을 때만)
  //  · 같은 Zone에 다시 묻는 것은 30초 뒤 · 요청·응답은 그 고장 인시던트 타임라인과 이벤트 로그에 남는다
  requestSupport(req, zk, inc, free, near) {
    const st = req.st, asked = (req.asked ??= {});
    const zones = Object.keys(ZONE_LABEL).filter((z) => z !== zk && this.techs.some((t) => (t.zone ?? 'main') === z));
    const ctr = (z) => { const L = this.techs.filter((t) => (t.zone ?? 'main') === z); return L.length ? { x: L.reduce((a, t) => a + t.home.x, 0) / L.length, z: L.reduce((a, t) => a + t.home.z, 0) / L.length } : { x: 0, z: 0 }; };
    zones.sort((a, b) => Math.hypot(ctr(a).x - st.x, ctr(a).z - st.z) - Math.hypot(ctr(b).x - st.x, ctr(b).z - st.z));
    const kindLabel = MAINT_KO[req.kind];
    for (const z of zones) {
      if (asked[z] != null && this.time - asked[z] < 30) continue;
      asked[z] = this.time;
      // 같은 계층(존 ↔ 존)은 명령하지 않는다: 요청 존 → 공장 오케스트레이터(결정 요청) → 빌려줄 존 가용 확인 → 공장 결정 (js/factoryos.js)
      const msg = `${ZONE_LABEL[zk]} 오케스트레이터 → 공장 오케스트레이터: 정비 지원 요청 (${st.name} ${kindLabel} · ${ZONE_LABEL[zk]} 정비 인력 모두 작업 중 · ${Math.round(this.time - req.waitFrom)}초 대기) → ${ZONE_LABEL[z]} 가용 확인`;
      if (inc) this.orch.step(inc, 'orch', 'report', msg);
      const fm = this.fos?.supportRequest(zk, st, kindLabel, this.time - req.waitFrom);
      const own = this.requests.filter((r) => !r.tech && (r.st.zone ?? 'main') === z && this.time >= r.readyAt);
      const pool = this.techs.filter((t) => (t.zone ?? 'main') === z && free(t)), t = near(pool, st);
      const why = !t ? `${ZONE_LABEL[z]} 정비 인력도 모두 작업 중` : own.some((r) => r.kind === 'repair') ? `${ZONE_LABEL[z]}에 배정 대기 중인 긴급수리 있음` : req.kind !== 'repair' && own.length ? `${ZONE_LABEL[z]}에 배정 대기 중인 정비 있음` : null;
      this.stats.supportReq = (this.stats.supportReq ?? 0) + 1;
      this.fos?.supportCheck(z, why);
      if (why) {
        if (fm) this.fos.supportDecide(fm, false, `${ZONE_LABEL[z]} 지원 불가 — ${why}`, z);
        if (inc) this.orch.step(inc, 'orch', 'decide', `공장 오케스트레이터: ${ZONE_LABEL[z]} 지원 불가 — ${why}`);
        this.log('info', `${ZONE_LABEL[z]} 오케스트레이터 정비 지원 거절`, { obs: msg, dec: why });
        continue;
      }
      if (fm) this.fos.supportDecide(fm, true, `${ZONE_LABEL[z]} ${t.id} 파견 (${ZONE_LABEL[z]} 대기 작업 없음)`, z, t.id);
      if (inc) this.orch.step(inc, 'orch', 'decide', `공장 오케스트레이터: 지원 승인 — ${ZONE_LABEL[z]} ${t.id} 파견 (${ZONE_LABEL[z]} 대기 작업 없음)`);
      this.log('act', `${ZONE_LABEL[z]} 오케스트레이터 정비 지원 승인`, { obs: msg, act: `${t.id} → ${st.name} ${kindLabel}` });
      this.stats.techBorrow = (this.stats.techBorrow ?? 0) + 1;
      return { tech: t, from: z };
    }
    return null;
  }

  techArrive(req) {
    const st = req.st, m = this.mode;
    if (req.kind === 'repair') this.orch.step(this.orch.find(`fail:${st.id}`), 'exec', 'act', `${req.tech?.id ?? '정비'} 현장 도착 · 수리 시작`);
    st.techOnSite = true;
    if (st.state !== 'DOWN') {
      st.state = 'MAINT'; st.maintKind = req.kind;
      st.repairRemaining = st.repairTotal = req.kind === 'pm' ? (m.pmTime || 90) * (0.8 + (st.zone ? this.zrand : this.rand)() * 0.4) : req.kind === 'filter' ? 40 * (0.9 + (st.zone ? this.zrand : this.rand)() * 0.2) : 15;   // 세척기 백필터 교체 약 40초
    }
  }

  finishRepair(st) {
    const kind = st.state === 'DOWN' ? 'repair' : st.maintKind;
    const o = this.orch;
    if (kind === 'repair') { const inc = o.find(`fail:${st.id}`); o.step(inc, 'exec', 'act', `수리 완료 — 건강도 회복`); o.later(0.5, () => o.close(inc, '복구 확인 · 생산 재개 · 인시던트 종료')); }
    else if (kind === 'cal' && st.request?.self) { const inc = o.find(`cal:${st.id}`); o.step(inc, 'cell', 'act', '자율 보정 완료 — 드리프트 0'); o.step(inc, 'orch', 'notify', '결과 통보 수신 (상위 조치 불필요)'); o.close(inc, '셀 자체 해결 · 종료'); }
    if (kind === 'repair') { st.health = 90 + (st.zone ? this.zrand : this.rand)() * 10; st.drift = 0; }
    else if (kind === 'pm') { st.health = 100; st.drift = 0; if (st.zone) this.stats.zonePm = (this.stats.zonePm ?? 0) + 1; else this.stats.pm++; }   // 확장 Zone 예지정비는 따로 센다
    else if (kind === 'filter') { this.washer?.maintained(); this.stats.washFilter = (this.stats.washFilter ?? 0) + 1; }   // 세척기 백필터 (세척액 오염 기준이면 세척액도)
    else { st.drift = 0; st.health = Math.min(100, st.health + 4); this.stats.cal++; }
    st.state = st.zone ? 'OK' : st.item ? (st.done ? 'BLOCKED' : 'BUSY') : 'STARVED';
    st.techOnSite = false; st.maintKind = null;
    this.requests = this.requests.filter((r) => r !== st.request);
    if (!st.request?.self) this.fac?.maintDone(st);   // FAC: 정비 완료 (셀 자율 보정은 정비요청 없음)
    st.request = null;
    this.emit('repaired', { st, kind });
    const label = { repair: '수리 완료', pm: '예지정비 완료', cal: '재보정 완료', filter: '세척기 필터 교체 완료' }[kind];
    this.log('ok', `${st.name} ${label}`, { obs: kind === 'filter' ? `${this.washer?.events[0]?.text ?? '백필터 교체'}, 세척 재개` : `건강도 ${st.health.toFixed(0)}% 회복, 라인 재가동` });
  }

  // 휴머노이드가 부품 선반을 채우는 자리: 선반 바깥쪽 (셀 옆쪽 선반이면 선반 뒤, 긴 쪽 선반이면 선반 옆)
  rackServiceLoc(st) {
    if (this.zone && st.id === 'PACK') return localLoc(st.def, PACK_GEO.lay.ammr.mag.x, PACK_GEO.lay.ammr.mag.z + 0.75, `${st.name} 포장재 매거진`);   // 포장대 매거진 뒤 (바깥쪽) — 접이식 상자·뚜껑 보충
    const p = st.ammrRacks?.[0];
    if (!p || p.mode === 'z') return localLoc(st.def, -2.4, AMMR.rackZ, `${st.name} 부품 선반`);
    return localLoc(st.def, p.rack.x + p.dir * 0.9, p.rack.z, `${st.name} 부품 선반`);   // 선반 뒤 (통로·AMR 경로와 떨어진 쪽)
  }

  // ── 무인공장: 휴머노이드 부품 보충 ─────────────────
  assignHelpers() {
    for (const req of this.partsReq) {
      if (req.helper) continue;
      const h = this.helpers.find((k) => !k.zone && k.idle && k.battery >= BATTERY.humanoid.low); if (!h) return;
      const st = req.st; req.helper = h;
      h.setTask(`부품 보충 → ${st.name}`, [
        // 대기존에서 바로 옆 진출입 줄(AGV 상차 자리를 비킨 x −41.2)로 나가 부품 칸 앞으로 옆걸음, 나올 때도 같은 줄로
        { go: h.pick, via: [{ x: LOC.WH_LANE_IN, z: h.home.z - 1.1 }, { x: LOC.WH_LANE_IN, z: h.pick.z }] },   // 충전 도크 앞(북쪽 1.1m)으로 나와 서쪽(들어가는) 줄로
        { until: () => !this.partsTracked || this.whParts > 0, task: '부품 랙 재고 대기 (입고 트럭 대기)' },
        { wait: 4, done: () => { const n = this.partsTracked ? Math.min(this.mode.partsCap - (st.parts ?? 0), this.whParts) : this.mode.partsCap; this.whParts -= this.partsTracked ? n : 0; h.carry = n; if (this.partsTracked) this.fac?.consume('parts', n, st.name); } },
        { go: { x: LOC.WH_LANE_OUT, z: LOC.WH_TOP_Z, aisle: 'F', name: '물류존 진출' }, via: [{ x: LOC.WH_LANE_OUT, z: h.pick.z }] },   // 나오는 줄(동쪽)로 A-1·A-2 도크 묶음 서쪽을 지나 북쪽 끝까지, 거기서 앞 통로(z 9)로 나간다
        { go: st.ammr ? this.rackServiceLoc(st) : localLoc(st.def, -1.0, SVC_Z, st.name) },   // AMMR 셀은 부품 선반 옆
        { wait: 5, done: () => {
          const n = typeof h.carry === 'number' ? h.carry : this.mode.partsCap; h.carry = false; st.parts = Math.min(this.mode.partsCap, (st.parts ?? 0) + n); st.partsReq = null;
          { const inc = this.orch.find(`rack:${st.id}`); this.orch.step(inc, 'exec', 'act', `${h.id} 선반 보충 완료 (${st.parts}개)`); this.orch.close(inc, '선반 재고 회복 · 인시던트 종료'); }
          this.partsReq = this.partsReq.filter((r) => r !== req);
          this.stats.refills = (this.stats.refills ?? 0) + 1;
        } },
        { go: h.home },
      ]);
    }
  }

  // ── 무인공장: 사족보행 순찰 점검 (열화상·진동·소음) ─────────────────
  planPatrol(q) {
    const list = q.zone ? this.zoneCells.filter((c) => c.zone === q.zone) : this.processing;   // 확장 Zone 사족보행은 자기 Zone 셀을 돈다
    if (!list.length) return;
    // 배터리가 30% 아래면 순찰 전에 충전 스테이션으로 돌아가 가득 찰 때까지 도킹 충전
    if (q.battery < 30) {
      this.log('info', `${q.id} 충전 스테이션 복귀`, { obs: `배터리 ${q.battery.toFixed(0)}%`, act: '도킹 충전 후 순찰 재개' });
      q.target = null;
      q.setTask('충전 스테이션 복귀', [{ go: q.home }, { do: () => { q.heading = q.zone ? facOf(q.zone).quadHeading : Math.PI; q.task = '도킹 충전'; } }, { charge: true }]);
      return;
    }
    // 다른 순찰 로봇이 향하는 설비는 건너뛴다 (같은 곳에 몰리지 않게)
    const taken = new Set(this.quads.filter((o) => o !== q && o.zone === q.zone).map((o) => o.target));
    let st = list[q.round % list.length];
    for (let k = 0; k < list.length && taken.has(st); k++) st = list[++q.round % list.length];
    q.round += 1; q.target = st;
    // 꼼꼼한 순찰: 셀 가장자리를 따라 점검 자리 2~3곳을 차례로 — 자리마다 점검 항목이 다르다 (열화상 · 진동 · 소음·누설)
    // 공정 방해 금지: 자리로 옮기기 전에 그 자리 1.6m 안에 AMR·지게차·사람·다른 로봇이 있으면 비킬 때까지 기다린다(최대 25초) · 정비 중인 정비 자리는 건너뛴다
    const pts = this.patrolPoints(st), steps = [];
    pts.forEach((p, i) => {
      if (i && !(pts[i - 1].x === p.x && pts[i - 1].z === p.z)) { let w0 = null; steps.push({ until: () => { w0 ??= this.time; return this.patrolClear(q, p) || this.time - w0 > 25; }, task: `순찰 점검 대기 — ${st.name} (공정 우선)` }); }
      const same = i && pts[i - 1].x === p.x && pts[i - 1].z === p.z;   // 같은 자리에서 다음 항목이면 움직이지 않는다
      steps.push(...(same ? [] : [i ? { go: p, via: [] } : { go: p }]), { do: () => { q.scanning = st; q.scanItem = p.item; } }, { wait: p.secs, done: () => { (q.scanItems ??= []).push(p.item); } });
    });
    steps.push({ do: () => { q.scanning = null; q.scanItem = null; this.patrolScan(q, st, q.scanItems ?? []); q.scanItems = []; } });
    q.setTask(`순찰 점검 → ${st.name} (${pts.length}곳)`, steps);
  }
  // 순찰 점검 자리 (셀 가장자리를 따라): 기존 점검 자리(scan) → 정비 자리(svc · 정비 중이면 빼고) → 그 반대편 — 모두 셀 판 밖 같은 줄 위
  patrolPoints(st) {
    const P0 = st.scan ?? this.patrolSpot(st), S = st.svc ?? (st.def ? svcLoc(st) : null), out = [{ ...P0, item: '로봇 관절·감속기 열화상', secs: 5 }];
    const main = !st.zone, special = main && this.zone && (st.id === 'SORT' || st.id === 'PACK');   // 부품분류(키팅 구역)·검사·포장(포장대)은 셀 앞이 설비 — 두 자리만
    // 적응가공 ①소재 식별 · ⑥CMM: 북쪽에 스캔 부스·측정실·엣지 서버·격리 통이 붙어 가장자리를 따라 걷지 못한다 — 한자리에서 세 항목을 차례로
    if (st.zone === 'adapt' && (st.cellId === 'MATL' || st.cellId === 'CMM')) return ['로봇 관절·감속기 열화상', '제어반·모터 진동 · 전류', '배관·케이블 · 소음(누설)'].map((item) => ({ ...P0, item, secs: 5 }));
    // 안전 펜스 셀(e-axle 조립·체결): 정비 자리 앞은 인터록 미닫이문 — 사족보행은 0.35m 더 바깥에서 본다
    const fenced = main && this.zone && (st.id === 'EA_ASSY' || st.id === 'EA_FAST'), S1 = fenced && S ? localLoc(st.def, 0.9, SVC_Z + 0.35, st.name) : S;
    if (S && !st.techOnSite && !st.request && Math.hypot(S.x - P0.x, S.z - P0.z) > 0.8) out.push({ ...S1, aisle: P0.aisle, item: '제어반·모터 진동 · 전류', secs: 5 });
    if (S && !special && !st.def?.wash && !(st.svcWash)) {   // 반대편: 정비 자리에서 점검 자리 반대쪽으로 같은 거리 (세척기 셀은 세척기 캐빈 쪽이라 뺀다)
      const dx = S.x - P0.x, dz = S.z - P0.z, L = Math.hypot(dx, dz);
      if (L > 0.8) { const k = Math.min(2.0, L) / L; out.push({ x: S.x + dx * k, z: S.z + dz * k, aisle: P0.aisle, name: P0.name, item: '배관·케이블 · 소음(누설)', secs: 5 }); }
    }
    return out;
  }
  // 점검 자리가 비었나 (공정 이동체 우선): 1.6m 안에 다른 이동체(AMR · 지게차 · 사람 · 휴머노이드 · 다른 사족보행 · 확장 Zone AMR)가 없으면
  patrolClear(q, p) {
    for (const m of [...this.movers, ...(this.extMovers ?? [])]) { if (m === q || m.id === q.id) continue; if (Math.hypot(m.x - p.x, m.z - p.z) < 1.6) return false; }
    for (const c of this.carriers ?? []) if (Math.hypot(c.x - p.x, c.z - p.z) < 1.6) return false;
    return true;
  }
  // 정밀조립 셀 순찰 점검 자리: 정비 위치(0.9)와 떨어진 셀 옆 모서리(3.0m) — 그 모서리에 AMMR 부품 선반이 있거나 운반 AMR 길이 1.2m 안으로 지나면 안쪽(1.95m)으로
  // (분류셀 출구에서 도어트림 줄로 비스듬히 오르는 AMR 길이 모서리 자리 0.85m 옆을 지나, 서 있는 사족보행 다리가 지나가는 AMR 차체에 닿았다)
  patrolSpot(st) {
    if (this.zone && st.id === 'SORT') return localLoc(st.def, -3.4, 2.4, st.name);   // 부품분류셀: 셀 앞은 키팅 구역(키트 컨베이어 · 검증 아치) — 셀 서쪽 모서리 밖 (정비 자리 −3.0 · 1.6 옆)
    if (this.zone && st.id === 'PACK') return localLoc(st.def, 3.5, SVC_Z, st.name);   // 검사·포장셀: 정비 자리(뚜껑 받침 동쪽 2.6) 옆
    const at = (x) => localLoc(st.def, x, SVC_Z, st.name), p = at(3.0);
    const seg = (a, b) => { const vx = b.x - a.x, vz = b.z - a.z, L = vx * vx + vz * vz || 1, t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.z - a.z) * vz) / L)); return Math.hypot(p.x - a.x - vx * t, p.z - a.z - vz * t); };
    const nearAmr = this.conveyors.some((c) => c.path.some((q, i) => i > 0 && seg(c.path[i - 1], q) < 1.2));
    return st.ammrRacks?.some((r) => r.mode === 'x' && r.dir > 0 && r.side > 0) || nearAmr ? at(1.95) : p;
  }
  patrolScan(q, st, items = []) {
    st.lastScan = this.time; st.scanItems = items;
    this.stats.scans = (this.stats.scans ?? 0) + 1;
    const rec = (result) => { (this.scanLog ??= []).push({ t: this.time, by: q.id, st: st.name, health: Math.round(st.health), drift: Math.round(st.drift * 100), result, items: items.length }); if (this.scanLog.length > 60) this.scanLog.shift(); if (result !== '정상' && result !== '점검 생략') this.stats['scan_' + result] = (this.stats['scan_' + result] ?? 0) + 1; };
    if (st.request || st.state === 'DOWN' || st.state === 'MAINT') return rec('점검 생략');
    // 혼합형 다중 에이전트: 순찰 보고는 정비·품질 에이전트 제안으로 메인 조정자에 올라간다 (agentHub) — 단일 에이전트는 바로 처리
    if (st.health < this.mode.pmThreshold + this.mode.scanPm && this.agentHub?.report({ kind: 'pm', st, prio: 5, critical: st.health <= this.mode.pmThreshold - 7, why: `${q.id} 열화상·진동 스캔 — 건강도 ${st.health.toFixed(0)}%`, by: 'maint', source: q.id })) {
      rec('예지정비');
    } else if (st.health < this.mode.pmThreshold + this.mode.scanPm) {
      rec('예지정비');
      if (this.requestTech(st, 'pm')) {
        this.log('plan', `${q.id} 순찰 이상 징후 · ${st.name}`, {
          obs: `열화상·진동 스캔 — 베어링 온도 상승, 진동 RMS 증가 (건강도 ${st.health.toFixed(0)}%)`,
          dec: 'IoT 임계치 도달 전 선제 정비',
          act: '정비 휴머노이드에 예지정비 배정',
        });
      }
    } else if (st.drift > 0.15 && !st.def.inspect && this.agentHub?.report({ kind: 'cal', st, prio: 5, why: `${q.id} 순찰 — 드리프트 ${(st.drift * 100).toFixed(0)}%`, by: 'quality', source: q.id })) {
      rec('재보정');
    } else if (st.drift > 0.15 && !st.def.inspect) {
      rec('재보정');
      if (this.selfCalibrate(st)) this.log('plan', `${q.id} 순찰 · ${st.name} 미세 편차`, { obs: `치수·토크 편차 드리프트 ${(st.drift * 100).toFixed(0)}%`, act: '셀 자율 재보정' });
    } else rec('정상');
  }

  // ── 드론 관제: 열린 인시던트(우선순위 순)마다 가장 가까운 가용 드론을 보낸다. 가용 드론이 없으면 더 낮은 우선순위 출동 중인 드론을 돌린다
  dispatchDrones() {
    if (!this.drones.length) return;
    const open = this.orch.incidents.filter((i) => i.status === 'open' && i.where && MISSION_PRIO[i.type] && !i.droneDone)
      .sort((a, b) => prioOf(a) - prioOf(b) || MISSION_PRIO[b.type] - MISSION_PRIO[a.type] || a.t0 - b.t0);   // 화재·인명(P1) → 시설 안전(P2) → 생산
    const dist = (d, w) => Math.hypot(d.x - w.x, d.z - w.z);
    for (const inc of open) {
      if (this.drones.some((d) => d.mission === inc)) continue;
      inc.droneWaitFrom ??= this.time;
      const zk = zoneAt(inc.where.x, inc.where.z, 0), mine = this.drones.filter((x) => (x.zone ?? 'main') === zk);   // 자기 Zone 드론만
      let d = mine.filter((x) => x.available).sort((a, b) => dist(a, inc.where) - dist(b, inc.where))[0];
      const lower = (x) => prioOf(x.mission) > prioOf(inc) || (prioOf(x.mission) === prioOf(inc) && MISSION_PRIO[x.mission.type] < MISSION_PRIO[inc.type]);
      if (!d) d = mine.filter((x) => x.mode === 'mission' && x.mission && lower(x)).sort((a, b) => prioOf(b.mission) - prioOf(a.mission) || MISSION_PRIO[a.mission.type] - MISSION_PRIO[b.mission.type] || dist(a, inc.where) - dist(b, inc.where))[0];
      if (d) { inc.droneWait = (inc.droneWait ?? 0) + (this.time - inc.droneWaitFrom); inc.droneWaitFrom = null; d.assign(inc); }
    }
  }

  // ── 드론 현장 관찰 → 오케스트레이터 대응 보강 ─────────────────
  // 드론이 사고 현장 상공에 도착하면 하방·짐벌 카메라 영상으로 현장 상황을 정리해 보고하고(관찰),
  // 공장 운영 SW(오케스트레이터·AI)가 그 정보를 대응 조치 수립 근거로 쓴다(판단 보강·조치 조정)
  droneObserve(inc) {
    const near = (x, z, r) => this.movers.filter((m) => Math.hypot(m.x - x, m.z - z) < r);
    const w = inc.where, ms = near(w.x, w.z, 5), carriers = ms.filter((m) => m.kind === 'carrier').length, people = ms.filter((m) => m.kind === 'worker' || m.kind === 'human').length;
    if (inc.type === 'equipment') {
      const st = [...this.processing, ...this.zoneCells].find((x) => `fail:${x.id}` === inc.key), tech = st?.request?.tech ?? this.techs.find((t) => t.task?.includes(st?.name ?? '#'));
      const d = tech ? Math.round(Math.hypot(tech.x - st.x, tech.z - st.z)) : null;
      return { text: `${st?.name ?? ''} 정지 · 연기·누유 없음 · 셀 주변 AMR ${carriers}대 정체${people ? ` · 사람 ${people}명` : ''}${d != null ? ` · 정비 로봇 ${d}m 거리` : ' · 정비 로봇 배정 대기'}`, carriers, people, st };
    }
    if (inc.type === 'field') {
      const ev = inc.ev, sz = ev?.type === 'leak' ? '약 1.5m 원형 확산' : ev?.type === 'debris' ? '통로 위 물체 1개' : ev?.type === 'smoke' ? '희미한 연기 · 화염 없음' : ev?.type === 'intrusion' ? '사람 1명 · 출입구 쪽으로 이동 중' : '이상 영역';
      return { text: `${ev?.label ?? '현장 이벤트'} · ${sz} · 주변 이동체 ${ms.length}대`, carriers, people };
    }
    if (inc.type === 'supply') return { text: `입고 도크 트럭 ${this.inbound?.docked ? '하차 중' : '없음'} · 창고 원자재 ${this.whRaw}박스 · 창고 앞 AGV 대기 ${this.vehicles.filter((v) => v.task?.includes('대기')).length}대`, carriers, people };
    if (inc.type === 'parts') { const st = this.processing.find((x) => `rack:${x.id}` === inc.key); return { text: `${st?.name ?? ''} 부품 선반 비어 있음 · 보충 휴머노이드 ${this.helpers.filter((h) => h.carry).length}대 운반 중`, carriers, people }; }
    return { text: '현장 이상 없음', carriers, people };
  }
  droneAssist(inc, d) {
    const o = this.orch, obs = this.droneObserve(inc);
    if (inc.drone) { inc.drone.tArrive = this.time; o.step(inc, 'field', 'detect', `🛸 ${d.id} 현장 중계 이어받음 — ${obs.text}`); return; }   // 교대 중계: 첫 도착·판단 보강은 한 번만
    inc.drone = { by: d.id, tArrive: this.time, dt: this.time - inc.t0, obs: obs.text };
    o.step(inc, 'field', 'detect', `🛸 ${d.id} 현장 도착 (+${(this.time - inc.t0).toFixed(1)}초) · 상공 영상 실시간 중계 — ${obs.text}`);
    let dec = '';
    if (inc.type === 'equipment' && obs.st) {
      const st = obs.st;
      if (st.state === 'DOWN' && !st.techOnSite && st.repairRemaining > 0) {   // 고장 부위·원인을 영상으로 먼저 파악 → 정비 로봇에 부품·공구 준비 지시
        const before = st.repairRemaining; st.repairRemaining *= 0.85; st.repairTotal *= 0.85;
        dec = `고장 부위 사전 파악 → 정비 로봇 부품·공구 준비 지시, 예상 수리 ${Math.round(before)}초 → ${Math.round(st.repairRemaining)}초`;
      } else dec = '정비 진행 상황 확인 · 현재 조치 유지';
      if (obs.carriers >= 2) dec += ` · 셀 앞 AMR ${obs.carriers}대 정체 → 투입 보류 유지`;
    } else if (inc.type === 'field') {
      const t = inc.ev?.type;
      dec = t === 'leak' ? '누유 범위 확정 → 청소 범위·우회 경로 확정, 대응 휴머노이드에 위치 전달' : t === 'smoke' ? '열·연기 확산 없음 확인 → 보호정지는 가장 가까운 셀만 유지' : t === 'intrusion' ? '진입자 위치 추적 → 감속 구역 유지 · 사족보행 거리 두고 추적 · 원격 관제 경보' : '물체 위치 확정 → 제거 경로 전달';
    } else if (inc.type === 'supply') dec = `입고 트럭 미도착 확인 → 공급 차질 확정 · 안전재고 운송 우선`;
    else if (inc.type === 'parts') dec = '선반 결품 확인 → 보충 우선순위 상향';
    o.step(inc, 'orch', 'decide', `판단 보강(${o.nameOf(inc)} · 드론 영상): ${dec}`);
    this.log('info', `${d.id} 사고 현장 중계 · ${inc.title}`, { obs: obs.text, dec: '드론 영상·현장 정보를 대응 근거로 반영', act: dec });
    this.stats.droneMissions = (this.stats.droneMissions ?? 0) + 1;
  }

  // 순찰 지점별 재방문 간격 (어느 드론이든) — 드론 운용 대수 산정 기준(재방문 p95)을 운영 중에 확인
  dronePatrolStats() {
    const g = [...(this.patrolGaps ?? [])].sort((a, b) => a - b);
    return g.length ? { mean: g.reduce((a, b) => a + b, 0) / g.length, p95: g[Math.min(g.length - 1, Math.floor(g.length * 0.95))], n: g.length } : null;
  }
  droneLog(d, where) {
    this.patrolLast ??= new Map(); const last = this.patrolLast.get(where);
    if (last != null) { (this.patrolGaps ??= []).push(this.time - last); if (this.patrolGaps.length > 300) this.patrolGaps.shift(); }
    this.patrolLast.set(where, this.time); (this.droneVisits ??= []).push({ t: this.time, by: d.id, where, battery: Math.round(d.battery) }); if (this.droneVisits.length > 40) this.droneVisits.shift(); }

  // ── 현장 이벤트: 발생 → 로봇 카메라 AI 감지 → 자율 대응 ─────────────────
  injectFieldEvent(type, x, z) {
    const E = FIELD_EVENTS[type]; if (!E) return null;
    this.fieldEvents ??= []; this.fieldSeq = (this.fieldSeq ?? 0) + 1;
    const ev = { id: this.fieldSeq, type, label: E.label, cls: E.cls, severity: E.severity, x, z, t0: this.time, detected: false, cleared: false };
    this.fieldEvents.push(ev);
    (this.fieldLog ??= []).push(ev); if (this.fieldLog.length > 50) this.fieldLog.shift();   // 처리 끝난 것도 남긴다 (FacOS 현장 감지 화면)
    return ev;
  }
  // 로봇 카메라 영상에서 처음 인식했을 때 (by: 이동체·로봇 이름, conf: 추론 신뢰도)
  detectFieldEvent(ev, by, conf, ref = null) {
    if (ev.detected || ev.cleared || ev.quiet) return;   // quiet: 주리 인시던트 예시가 「AI 감지」 단계 전까지 감지를 막아 둔 이벤트
    ev.detected = true; ev.detectedBy = by; ev.conf = conf; ev.tDetect = this.time; ev.detRef = ref;   // ref: 감지한 카메라 (로봇 카메라 · CCTV) — 현장 대응 팝업이 그 영상을 띄운다
    { const dm = ref?.type === 'mover' ? this.movers.find((m) => m.id === ref.id) : ref?.type === 'cctv' ? this.cctv?.cams.find((c) => c.id === ref.id) : null; ev.detDist = dm ? Math.round(Math.hypot(dm.x - ev.x, dm.z - ev.z) * 10) / 10 : null; }   // 감지 당시 카메라까지 거리 (팝업 「감지 거리」)
    const o = this.orch, inc = o.open('field', `ev:${ev.id}`, `현장 이벤트 · ${FIELD_EVENTS[ev.type].label}`, by, { where: { x: ev.x, z: ev.z }, prio: FIELD_EVENTS[ev.type].prio ?? 2 });
    inc.ev = ev;
    ev.inc = inc;
    // 감지 로봇 → 서버: 감지 이벤트(추론 결과 · 위치) 바로 · 앞뒤 10초 영상 클립은 10초 뒤
    const det = ref?.type === 'cctv' ? `cctv.${ref.id}` : by;
    this.fieldTx(ev, 'detect', det, 'detect', { incident: inc.id, type: ev.type, label: FIELD_EVENTS[ev.type].label, cls: FIELD_EVENTS[ev.type].cls, conf: Math.round(conf * 100) / 100, x: Math.round(ev.x * 100) / 100, z: Math.round(ev.z * 100) / 100, severity: ev.severity });
    o.later(10, () => this.fieldTx(ev, 'detect', det, 'clip', { incident: inc.id, codec: 'H.264', resolution: ref?.type === 'cctv' ? '1920x1080' : '1280x720', seconds: 20, from: Math.round((ev.tDetect - 10) * 10) / 10, to: Math.round((ev.tDetect + 10) * 10) / 10, bytes: ref?.type === 'cctv' ? 10_400_000 : 6_100_000 }));
    o.step(inc, 'field', 'detect', `${by} 카메라 AI 추론 — ${FIELD_EVENTS[ev.type].cls} 신뢰도 ${conf.toFixed(2)}`);
    o.step(inc, 'cell', 'self', ev.type === 'intrusion' ? '자체 조치: 주변 로봇 협동 감속 · 접근 금지 구역 표시' : '자체 조치: 감지 로봇 감속·우회 · 해당 구역 표시');
    o.later(0.5, () => o.step(inc, 'cell', 'report', `상위 보고: ${FIELD_EVENTS[ev.type].label} · 위치 x ${ev.x.toFixed(1)}, z ${ev.z.toFixed(1)}`));
    const E = FIELD_EVENTS[ev.type], P = E.prio ?? 2, where = `x ${ev.x.toFixed(1)} · z ${ev.z.toFixed(1)}`;
    const near = this.processing.reduce((b, st) => (Math.hypot(st.x - ev.x, st.z - ev.z) < Math.hypot(b.x - ev.x, b.z - ev.z) ? st : b), this.processing[0]);
    const loc = { x: ev.x, z: ev.z + (ev.z >= 0 ? 1.0 : -1.0), aisle: ev.z >= 0 ? 'F' : 'B', name: E.label };
    let act = '';
    const dispatch = () => {
    if (E.response === 'clean') {
      // 정비실 휴머노이드(대기 중 우선)가 정비실에서 청소 도구를 챙겨 출동 — 없으면 다른 휴머노이드
      // 우선순위: 대기 중 정비 휴머노이드 → 더 낮은 우선순위 일(예지정비·생산 작업)을 하던 휴머노이드를 돌린다 (더 급한 안전 대응 중인 로봇은 건드리지 않음)
      const h = this.pickResponder(ev, P);
      if (!h) { o.step(inc, 'orch', 'decide', `대응 자원 대기 — 휴머노이드가 모두 같거나 더 높은 우선순위 대응 중 (3초 뒤 재배정)`); o.later(3, () => { if (!ev.cleared) dispatch(); }); return; }
      if (h) {
        const resume = this.preemptJob(h, inc, P);   // 하던 일은 처리 후 이어서 (현장 작업 중이었으면 그 셀로 돌아가 이어 한다)
        h.job = { prio: P, ev, label: E.label };
        const kit = TOOL_KITS[ev.type] ? ev.type : 'debris', T = toolSteps(this, h, kit, inc), K = TOOL_KITS[kit];
        const A = this.approach(h, ev, loc.name), goSite = A ? [{ go: A.entry }, { go: A.spot, via: A.via, soft: true }] : [{ go: loc, soft: true }], leave = A ? [{ go: A.entry, via: [...A.via].reverse() }] : [];   // 현장까지 최단 경로 (가까운 통로 → 셀을 비켜 현장) · 돌아갈 때는 온 길로 통로까지
        h.setTask(`${E.task} → ${near.name} 앞 (${K.label})`, [...T.take, ...goSite, { do: () => o.step(inc, 'exec', 'act', `${h.id} 현장 도착 · ${K.label}로 ${E.task} 시작`) },
          { wait: 8, done: () => { ev.cleared = true; ev.tClear = this.time; this.endJob(h, ev); this.log('ok', `${E.label} 처리 완료`, { obs: `${h.id}가 ${K.label}(${K.items})로 ${E.task} 완료`, act: '구역 정상화 · 도구 반납' }); o.step(inc, 'exec', 'act', `${E.task} 완료 — 도구 정비실 반납`); o.close(inc, '구역 정상화 확인 · 인시던트 종료'); } },
          ...leave, ...T.back, ...(resume.length ? [...T.exit, ...resume] : T.home(h.home))]);
        ev.responder = h.id; act = `${h.id} 출동 — 정비실에서 ${K.label}(${K.items}) 챙겨 ${E.task} (작업 중이던 일은 처리 후 재개)`;
      }
    } else if (E.response === 'inspect') {
      const q = this.quads.filter((k) => (k.zone ?? 'main') === zoneAt(ev.x, ev.z, 0)).sort((a, b) => Math.hypot(a.x - ev.x, a.z - ev.z) - Math.hypot(b.x - ev.x, b.z - ev.z))[0];
      if (q) {
        q.setTask(`${E.task} → ${near.name} 부근`, [{ go: loc, soft: true }, { do: () => { q.scanning = near; o.step(inc, 'exec', 'act', `${q.id} 현장 도착 · 열화상·가스 센서 점검`); } }, { wait: 6, done: () => {
          q.scanning = null; ev.cleared = true; ev.tClear = this.time;
          this.log('ok', `${E.label} 확인 — 이상 없음`, { obs: `${q.id} 열화상·가스 센서 점검: 발열·연소 흔적 없음 (스팀 오인 추정)`, act: '알람 해제' });
          o.step(inc, 'exec', 'act', '점검 결과: 발열·연소 흔적 없음 (스팀 오인)');
          this.resumeCells(ev, inc, '오탐 확인 · 알람 해제 · 인시던트 종료');
        } }]);
        ev.responder = q.id; act = `${q.id} 출동 — 열화상·가스 센서 정밀 점검`;
      }
      // 화재 초기 대응 대비: 대기 중인 정비 휴머노이드가 정비실에서 소화기를 챙겨 현장 옆에서 대기 (점검 끝나면 반납)
      // 화재(P1)는 최우선: 대기 중인 휴머노이드가 없으면 예지정비·수리·부품 보충 중인 휴머노이드를 돌려 소화기를 챙긴다 (하던 일은 해소 후 이어서)
      const fx = this.pickResponder(ev, P);
      if (fx) {
        const was = fx.idle ? null : fx.task, resume = this.preemptJob(fx, inc, P); fx.job = { prio: P, ev, label: '소화 대기' };
        const T = toolSteps(this, fx, 'smoke', inc), side = { ...loc, x: loc.x + 1.4, name: `${E.label} 소화 대기` };
        const A = this.approach(fx, ev, side.name, 1.4), goSite = A ? [{ go: A.entry }, { go: A.spot, via: A.via, soft: true }] : [{ go: side, soft: true }], leave = A ? [{ go: A.entry, via: [...A.via].reverse() }] : [];   // 현장 옆까지 최단 경로
        fx.setTask(`소화기 대기 → ${near.name} 부근 (소화기)`, [...T.take, ...goSite, { do: () => o.step(inc, 'exec', 'act', `${fx.id} 소화기 들고 현장 대기`) }, { until: () => ev.cleared }, { do: () => this.endJob(fx, ev) }, ...leave, ...T.back, ...(resume.length ? [...T.exit, ...resume] : T.home(fx.home))]);
        act += ` · ${fx.id} 소화기 챙겨 현장 대기${was ? ` (P1 화재 우선 — "${was}" 중단 후 재개)` : ''}`;
      }
    } else {
      // 사람 진입: 진입자는 통로를 따라 정밀조립Zone 밖으로 나간다(startIntruder) — 가장 가까운 사족보행이 4m 거리를 두고 따라가며 행동 · 동선을 보고(startEscort)
      ev.until = this.time + 300;   // 안전장치: 5분 안에 나가지 않으면 원격 관제 요원이 확인했다고 보고 닫는다
      const q0 = this.pickEscort(ev);
      this.startIntruder(ev, q0);
      const q = this.startEscort(ev, inc, q0);
      act = `주변 셀 안전 감속 25% 긴급 명령 · 접근 금지 구역 설정, 원격 관제 요원 호출${q ? ` · ${q.id} 출동 — ${ESCORT_GAP}m 거리를 두고 진입자 추적 · 행동 · 동선 보고` : ' · CCTV로 진입자 추적'}`;
    }
    o.step(inc, 'orch', 'decide', `우선순위 ${PRIORITY[P].label}${P === 1 ? ' — 최우선 처리 (예지정비·재보정 보류, 대응 자원 선점)' : ' — 생산·효율 작업보다 먼저'} · 판단(${o.nameOf(inc)}): ${E.response === 'clean' ? '작업 경로 안전 위협 — 즉시 제거' : E.response === 'inspect' ? '화재 초기 징후 가능성 — 근접 확인' : '무인 구역 사람 진입 — 안전 우선'}`);
    o.step(inc, 'orch', 'command', `명령: ${act || '대응 자원 없음 — 원격 관제 호출'}`);
    // 긴급 명령을 셀 현장으로 보낸다: 사람 진입 → 주변 셀 안전 감속, 연기 의심 → 가장 가까운 셀 보호정지 (해소되면 재개 명령)
    ev.cmdCells = E.response === 'safety' ? this.processing.filter((st) => !st.standby && Math.hypot(st.x - ev.x, st.z - ev.z) < 9).map((st) => st.id) : E.response === 'inspect' ? [near.id] : [];
    if (!ev.cmdCells.length && E.response === 'safety') ev.cmdCells = [near.id];
    for (const id of ev.cmdCells) this.cmd.issue(E.response === 'safety' ? 'SAFE_SPEED' : 'SAFE_STOP', id, null, { inc, why: E.label });
    this.log('alert', `오케스트레이터 명령 · ${E.label}`, { obs: `${by} 보고 수신`, dec: `${o.nameOf(inc)} 판단`, act });
    };
    o.later(o.latencyFor(P), dispatch);   // 화재·인명(P1)은 판단 대기를 줄여 바로 명령
    this.log('alert', `AI 비전 감지 · ${E.label}`, {
      obs: `${by} 카메라 영상 추론 — ${E.cls} 신뢰도 ${conf.toFixed(2)} · ${near.name} 부근 (${where})`,
      dec: '셀·로봇 자체 조치 후 공장 오케스트레이터에 보고',
      act: `${PRIORITY[P].label} · 오케스트레이터 판단 대기 (약 ${o.latencyFor(P).toFixed(1)}초)`,
    });
  }
  // ── 현장 이벤트 대응 휴머노이드의 최단 경로 ─────────────────
  // 정비실(도구) → 통로(route) → 현장. 통로는 현장 앞뒤 두 통로(정밀조립 통로 F·B · 바깥 시설 통로 FF·BB) 가운데 걷는 거리가 짧은 쪽을 고르고,
  // 통로에서 현장까지는 셀 · 투입구 · 적재장을 비켜 가는 가장 짧은 길(0.5m 격자 · 직각 보행 · 꺾는 횟수 적게)을 찾는다.
  // 정밀조립Zone 안(통로 F ~ B 사이)은 AMR 라인(z 0)을 건너지 않게 현장 쪽 통로로만 들어간다. 길을 못 찾으면 null (기존 경로)
  fieldBlocks() {
    return (this._fieldBlocks ??= [
      ...this.stations.map((st) => ({ x: st.x, z: st.z, hx: 2.0, hz: 2.0 })),
      ...EXTRA_ZONES.flatMap((Z) => [...Object.values(Z.cells).map((c) => ({ x: Z.origin.x + c.x, z: Z.origin.z + c.z, hx: 2.4, hz: (c.type === 'mill5' || c.type === 'turn' ? 4.6 : 3.0) - 1.2 })),
        { x: Z.origin.x + Z.src.x, z: Z.origin.z + Z.src.z, hx: 2.4, hz: 2.6 }, { x: Z.origin.x + Z.sink.x, z: Z.origin.z + Z.sink.z, hx: 2.4, hz: 1.4 }]),
    ]);
  }
  approach(m, ev, name, dx = 0, off = 1.0) {
    const R = roomOf(m), from = roomPt(ROOM_OUT_LX, ROOM_FRONT_LZ, `${R.label} 앞`, R), tx = ev.x + dx, H = 0.5, PAD = 0.45, TURN = 0.3;
    if (tx < LEFT + 2 || tx > RIGHT - 2 || ev.z > AISLE.FF || ev.z < AISLE.BB) return null;
    const blocks = this.fieldBlocks(), hit = (x, z) => blocks.some((b) => Math.abs(x - b.x) < b.hx + PAD && Math.abs(z - b.z) < b.hz + PAD);
    const len = (a, pts) => { let d = 0, q = a; for (const p of pts) { d += Math.hypot(p.x - q.x, p.z - q.z); q = p; } return d; };
    let best = null;
    for (const a of ev.z >= AISLE.F ? ['F', 'FF'] : ev.z >= 0 ? ['F'] : ev.z > AISLE.B ? ['B'] : ['B', 'BB']) {
      const az = AISLE[a], sg = az >= ev.z ? 1 : -1, tz = ev.z + sg * Math.min(off, Math.abs(az - ev.z));
      if (hit(tx, tz)) continue;
      // 격자: 현장 대기 자리(0, 0)에서 통로 쪽으로 J줄 (맨 끝 줄은 통로 가운데), 반대쪽으로 6줄(3m) · 좌우 24m
      const J = Math.max(0, Math.ceil(Math.abs(az - tz) / H - 1e-6)), j0 = J ? -6 : 0, i0 = -Math.floor(Math.min(24, tx - (LEFT + 1.5)) / H), i1 = Math.floor(Math.min(24, RIGHT - 1.5 - tx) / H), W = i1 - i0 + 1, N = W * (J - j0 + 1);
      const X = (i) => tx + i * H, Z = (j) => (j === J ? az : tz + sg * j * H), id = (i, j) => (j - j0) * W + (i - i0);
      const free = new Uint8Array(N); for (let j = j0; j <= J; j++) for (let i = i0; i <= i1; i++) free[id(i, j)] = j === J || !hit(X(i), Z(j)) ? 1 : 0;
      // 현장 자리에서 퍼져 나가는 최단 거리 (상태 = 칸 × 들어온 방향, 꺾을 때마다 TURN만큼 더)
      const D = [[1, 0], [-1, 0], [0, 1], [0, -1]], dist = new Float64Array(N * 4).fill(Infinity), prev = new Int32Array(N * 4).fill(-1), heap = [];
      const push = (k, d) => { heap.push([d, k]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
      const pop = () => { const t = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let c = 0; for (;;) { let n = c * 2 + 1; if (n >= heap.length) break; if (n + 1 < heap.length && heap[n + 1][0] < heap[n][0]) n++; if (heap[c][0] <= heap[n][0]) break; [heap[c], heap[n]] = [heap[n], heap[c]]; c = n; } } return t; };
      for (let k = 0; k < 4; k++) { dist[id(0, 0) * 4 + k] = 0; push(id(0, 0) * 4 + k, 0); }
      while (heap.length) {
        const [d, s] = pop(); if (d > dist[s]) continue;
        const c = s >> 2, dir = s & 3, i = (c % W) + i0, j = Math.floor(c / W) + j0;
        for (let k = 0; k < 4; k++) {
          const ni = i + D[k][0], nj = j + D[k][1]; if (ni < i0 || ni > i1 || nj < j0 || nj > J || !free[id(ni, nj)]) continue;
          const nd = d + Math.hypot(X(ni) - X(i), Z(nj) - Z(j)) + (k === dir ? 0 : TURN), ns = id(ni, nj) * 4 + k;
          if (nd < dist[ns]) { dist[ns] = nd; prev[ns] = s; push(ns, nd); }
        }
      }
      // 통로 위 어느 점에서 들어가면 정비실부터 걷는 거리가 가장 짧은가
      for (let i = i0; i <= i1; i++) for (let k = 0; k < 4; k++) {
        const s = id(i, J) * 4 + k; if (dist[s] === Infinity) continue;
        const entry = { x: X(i), z: az, aisle: a, name: `${name} 앞 통로` }, total = len(from, route(from, entry)) + dist[s];
        if (!best || total < best.total - 1e-6) best = { total, a, entry, tz, s, prev, cell: (q) => { const c = q >> 2; return { x: X((c % W) + i0), z: Z(Math.floor(c / W) + j0) }; } };
      }
    }
    if (!best) return null;
    const pts = []; for (let s = best.s; s >= 0; s = best.prev[s]) pts.push(best.cell(s));   // 통로 → 현장
    const via = pts.slice(1, -1).filter((p, i, arr) => { const q = i ? arr[i - 1] : pts[0], n = i < arr.length - 1 ? arr[i + 1] : pts[pts.length - 1]; return Math.abs((p.x - q.x) * (n.z - p.z) - (p.z - q.z) * (n.x - p.x)) > 1e-6; });   // 꺾는 점만
    return { entry: best.entry, spot: { x: tx, z: best.tz, aisle: best.a, name }, via, total: best.total };
  }
  // ── 문제 해결 우선순위 (orchestrator.js PRIORITY) ─────────────────
  // 이동 로봇이 하는 일의 우선순위: 대기 99 · 안전 대응 1~2 · 긴급수리 3 · 부품 보충 4 · 예지정비·재보정 5
  jobPrio(m) { return m.idle ? 99 : m.job?.prio ?? 4; }
  // 현장 이벤트 대응 휴머노이드: 대기 중인 정비 휴머노이드(가까운 순) → 우선순위가 더 낮은 일을 하던 휴머노이드(덜 급한 일 · 가까운 순)
  pickResponder(ev, P) {
    const dist = (a) => Math.hypot(a.x - ev.x, a.z - ev.z);
    const zk = zoneAt(ev.x, ev.z, 0);   // 확장 Zone 안에서 난 일은 그 Zone 인력이, 그 밖은 정밀조립Zone 인력이 (물류 키트 휴머노이드는 제외)
    const ok = (k) => k.kind === 'humanoid' && (k.zone ?? 'main') === zk && k.role !== 'kit' && this.jobPrio(k) > P && !(k.tool === 'smoke' && k.job?.prio <= P) && k.battery > 15;
    const techs = this.techs.filter(ok), helpers = this.helpers.filter(ok);
    const order = (a, b) => (b.idle - a.idle) || (this.jobPrio(b) - this.jobPrio(a)) || (dist(a) - dist(b));
    return techs.filter((k) => k.idle).sort(order)[0] ?? [...techs, ...helpers].sort(order)[0] ?? null;
  }
  // 하던 일을 멈추고 이어 할 단계 — 셀 현장에서 수리·정비 중이었으면 작업을 잠시 멈추고(진행률 유지), 돌아와서 이어 한다
  preemptJob(m, inc, P) {
    if (m.idle) return [];
    const prev = m.job, steps = m.steps;
    m.prevJob = prev ?? { prio: 4 };
    const st = prev?.st;
    let rest = steps;
    if (st && st.techOnSite && st.request === prev.req) {
      st.techOnSite = false;
      rest = [{ go: svcFor(st, prev.req?.kind) }, { do: () => { if (st.request === prev.req) { st.techOnSite = true; this.orch.step(this.orch.find(`fail:${st.id}`), 'exec', 'act', `${m.id} 안전 대응 후 복귀 · 수리 재개`); } } }, ...steps];
    }
    this.stats.preempts = (this.stats.preempts ?? 0) + 1;
    if (prev?.prio) (this.preemptLog ??= []).push({ t: this.time, who: m.id, from: prev.prio, to: P });
    this.orch.step(inc, 'orch', 'command', `${PRIORITY[P].short} 우선 — ${m.id} "${m.task ?? '작업'}"(${PRIORITY[prev?.prio ?? 4].short}) 중단 → 안전 대응 후 재개`);
    if (st) { const fi = this.orch.find(`fail:${st.id}`); this.orch.step(fi, 'orch', 'decide', `${m.id} 상위 우선순위(${PRIORITY[P].label}) 대응으로 잠시 이탈 — 대응 후 복귀`); }
    return rest;
  }
  endJob(m, ev) { if (m.job?.ev === ev) { m.job = m.prevJob ?? null; m.prevJob = null; } }

  // 현장 이벤트로 멈추거나 감속한 셀에 재개 명령을 보내고, 셀 완료 보고를 받은 뒤 인시던트를 닫는다
  resumeCells(ev, inc, closeText) {
    const code = ev.type === 'intrusion' ? 'SAFE_SPEED_OFF' : 'RESUME';   // 감속은 감속 해제, 보호정지는 운전 재개
    const o = this.orch, cs = (ev.cmdCells ?? []).map((id) => this.cmd.issue(code, id, null, { inc, why: `${ev.label} 해소` })).filter(Boolean);
    if (!cs.length) return o.close(inc, closeText);
    const wait = () => (cs.every((c) => c.state === 'done' || c.state === 'rejected') ? o.close(inc, closeText) : o.later(0.3, wait));
    wait();
  }
  // CCTV 배치 (사각지대 없는 배치 — 라인 배치가 같으면 캐시)
  get cctv() { return (this._cctv ??= planCCTV(this)); }
  // 현장 로봇 → 서버 업링크 기록 — UNS {존}/_field/{로봇}/detect · clip · ack · status · track · done (uns.js가 발행 · 현장 대응 팝업 「서버 전송」이 같은 기록을 보여 준다)
  fieldTx(ev, role, robot, kind, body) {
    this.fieldTxSeq = (this.fieldTxSeq ?? 0) + 1;
    const mv = this.movers.find((x) => x.id === robot || x.uid === robot);   // 토픽은 자산 ID(uid · 영문) — 이름(id)은 본문에
    const m = { seq: this.fieldTxSeq, t: this.time, ev: ev.id, zone: zoneAt(ev.x, ev.z, 0) ?? 'main', role, robot: mv?.id ?? String(robot), uid: mv?.uid ?? String(robot), kind, body };
    m.bytes = JSON.stringify(body).length + 80;   // MQTT 고정 헤더 · 토픽 · 속성 몫 대략
    (this.fieldTxLog ??= []).push(m); if (this.fieldTxLog.length > 400) this.fieldTxLog.shift();
    (ev.tx ??= []).push(m); if (ev.tx.length > 80) ev.tx.shift();
    return m;
  }
  // 대응 · 추적 로봇 상태를 2초마다 서버로 (위치 · 속도 · 배터리 · 현장까지 거리 — 추적 중이면 진입자 거리 · 행동 · 동선)
  fieldStatus(ev) {
    const m = this.movers.find((x) => x.id === ev.responder); if (!m) return;
    const E = ev.escort?.q === m ? ev.escort : null, role = E ? 'escort' : 'respond', r2 = (v) => Math.round(v * 100) / 100;
    if (!ev.txAck) { ev.txAck = true; this.fieldTx(ev, role, m.id, 'ack', { incident: ev.inc?.id, accepted: true, task: m.task ?? null }); }
    const d = Math.hypot(m.x - ev.x, m.z - ev.z);
    const body = { incident: ev.inc?.id, kind: m.kind, task: m.task ?? null, x: r2(m.x), z: r2(m.z), heading: Math.round(((m.heading ?? 0) * 180 / Math.PI + 360) % 360), speed: m.moving ? r2(m.speed ?? 0) : 0, battery: Math.round(m.battery ?? 100), distToEvent: r2(d) };
    if (E) {
      const W = ev.walk;
      Object.assign(body, { phase: E.phase, gap: r2(d), minGap: E.minGap != null && E.minGap < 99 ? r2(E.minGap) : null, keepGap: ESCORT_GAP, person: { x: r2(ev.x), z: r2(ev.z), state: W?.done ? 'left' : W?.phase ?? null, walked: r2(W?.dist ?? 0), trail: ev.trail?.length ?? 0, exit: W ? (W.exitX === RIGHT ? 'right' : 'left') : null }, reports: ev.acts?.length ?? 0 });
    }
    this.fieldTx(ev, role, m.id, 'status', body);
  }
  updateFieldEvents(dt = 0, mdt = dt) {
    if (!this.fieldEvents?.length) return;
    for (const ev of this.fieldEvents) if (!ev.cleared && ev.walk) { this.updateIntruder(ev, dt); this.updateEscort(ev, mdt); }
    for (const ev of this.fieldEvents) {
      if (ev.detected && ev.responder && !ev.cleared && this.time - (ev.txT ?? -9) >= 2) { ev.txT = this.time; this.fieldStatus(ev); }
      if (ev.cleared && ev.responder && !ev.txDone) { ev.txDone = true; this.fieldTx(ev, ev.escort ? 'escort' : 'respond', ev.responder, 'done', { incident: ev.inc?.id, result: 'cleared', duration: Math.round(this.time - (ev.tDetect ?? ev.t0)), ...(ev.escort ? { walked: Math.round(ev.walk?.dist ?? 0), trail: ev.trail?.length ?? 0, reports: ev.acts?.length ?? 0, minGap: ev.escort.minGap != null && ev.escort.minGap < 99 ? Math.round(ev.escort.minGap * 100) / 100 : null, joined: ev.escort.phase === 'follow' } : {}) }); }
    }
    for (const ev of this.fieldEvents) {
      if (!ev.cleared && ev.until && this.time >= ev.until) {
        ev.cleared = true; ev.tClear = this.time; this.log('ok', `${ev.label} 해소`, { obs: '진입자 구역 이탈 확인', act: '로봇 정상 속도 복귀' });
        if (ev.escort && ev.escort.phase !== 'follow') { const q = ev.escort.q; q.path = null; q.steps = [{ do: () => this.escortEnd(ev) }]; }   // 합류 전에 나갔으면 합류하러 가던 길을 멈추고 순찰로
        this.orch.step(ev.inc, 'exec', 'act', '진입자 구역 이탈 확인');
        this.resumeCells(ev, ev.inc, '안전 확인 · 인시던트 종료');
      }
      if (!ev.cleared && !ev.detected && this.time - ev.t0 > 600) ev.cleared = true;   // 10분 동안 아무도 못 보면 정리
    }
    this.fieldEvents = this.fieldEvents.filter((e) => !e.cleared || this.time - e.tClear < 2);
  }

  // ── 사람 진입: 진입자 이동 · 사족보행 추적 보고 ─────────────────
  // 진입자: 그 자리에서 9초 두리번거린 뒤 통로(F · B)로 나와, 통로를 따라 좌우 세로 통로(x −35.5 · 30) 끝으로 가서 정밀조립Zone 밖(|z| 19.5)으로 나간다.
  //   나가는 길 4가지(왼쪽 · 오른쪽 × 앞 · 뒤 통로) 중 추적 로봇과 가장 멀리 떨어진 길 — 로봇과 마주치지 않는다 (로봇은 뒤에서 따라온다)
  //   통로까지 곧게 나가는 길이 셀을 가로지르면 셀 사이 빈 곳으로 먼저 비켜선다 · 가는 길 35~55% 지점에서 셀 앞에 8초 멈춰 선다 · 나가면 이벤트가 닫힌다(until) · 사족보행은 뒤로 돌아와(2.5m/s) 합류 지점에 닿은 뒤 동선을 따라 따라잡아 4m 안팎에서 합류(포착)
  startIntruder(ev, q = null) {
    const hit = (a, b) => this.stations.some((st) => { for (let t = 0; t <= 1; t += 0.05) { const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t; if (Math.abs(x - st.x) < 2.6 && Math.abs(z - (st.z ?? 0)) < 2.6) return true; } return false; });
    const plan = (az, ex, dx) => { const s0 = { x: ev.x + dx, z: ev.z }; return [{ x: ev.x, z: ev.z }, ...(dx ? [s0] : []), ...route({ ...s0, aisle: az }, { x: ex, z: az === 'F' ? 19.5 : -19.5, aisle: az })]; };
    const away = (P) => { if (!q) return 99; let m = 99; for (let k = 0; k + 1 < P.length; k++) for (let t = 0; t <= 1; t += 0.1) m = Math.min(m, Math.hypot(P[k].x + (P[k + 1].x - P[k].x) * t - q.x, P[k].z + (P[k + 1].z - P[k].z) * t - q.z)); return m; };
    const len = (P) => P.slice(1).reduce((a, p, k) => a + Math.hypot(p.x - P[k].x, p.z - P[k].z), 0);
    let best = null;
    for (const ex of [RIGHT, LEFT]) for (const az of ['F', 'B']) for (const dx of [0, 1.5, -1.5, 3, -3, 4.5, -4.5, 6, -6, 8, -8]) {
      const P = plan(az, ex, dx), li = dx ? 2 : 1;
      if (hit(P[0], P[1]) || (dx && hit(P[1], P[2]))) continue;
      const sc = Math.min(away(P), 8) * 10 - len(P) * 0.1 - Math.abs(dx);   // 로봇과 8m 이상 떨어지면 충분 — 그다음은 짧은 길 · 작은 옆걸음
      if (!best || sc > best.sc) best = { P, li, az, ex, sc };
      break;   // 이 통로 · 출구는 옆걸음이 가장 작은 것 하나만
    }
    best ??= { P: plan('F', RIGHT, 0), li: 1, az: 'F', ex: RIGHT };
    const pts = best.P, L = len(pts);
    ev.walk = { pts, k: 1, laneIdx: best.li, az: best.az, exitX: best.ex, phase: 'look', until: this.time + 9, stopAt: L * (0.35 + this.rand() * 0.2), stopped: false, dist: 0, len: L, t0: this.time, blockT: 0 };
    ev.trail = [{ t: this.time, x: ev.x, z: ev.z }]; ev.heading = Math.atan2(pts[1].x - ev.x, pts[1].z - ev.z) || 0; ev.acts = [];
    this.intruderAct(ev, '진입 지점에서 멈춰 주변을 두리번거림');
  }
  // 진입자 행동 기록 — 추적 중인 사족보행이 보고한다 (합류 전에는 CCTV 추적으로)
  intruderAct(ev, what) {
    (ev.acts ??= []).push({ t: this.time, what, x: ev.x, z: ev.z });
    const E = ev.escort, by = E?.phase === 'follow' ? `${E.q.id} 보고` : 'CCTV 추적';
    if (E?.phase === 'follow') this.fieldTx(ev, 'escort', E.q.id, 'track', { incident: ev.inc?.id, action: what, person: { x: Math.round(ev.x * 100) / 100, z: Math.round(ev.z * 100) / 100 }, gap: Math.round(Math.hypot(ev.x - E.q.x, ev.z - E.q.z) * 100) / 100, n: ev.acts.length });   // 추적 로봇의 행동 · 동선 보고
    this.orch.step(ev.inc, 'exec', 'act', `${by}: 진입자 ${what}`);
    this.log('info', `진입자 행동 · ${what}`, { obs: `${by} (${ev.x.toFixed(1)}, ${ev.z.toFixed(1)})`, act: E ? `${E.q.id} ${ESCORT_GAP}m 거리 유지 추적` : '관제 요원 확인' });
  }
  updateIntruder(ev, dt) {
    const W = ev.walk; if (!W || W.done || dt <= 0) return;
    if (this.time >= W.until) {
      if (W.phase !== 'walk') { W.phase = 'walk'; this.intruderAct(ev, W.stopped ? '다시 걷기 시작 — 출구 쪽으로' : `${W.az === 'F' ? '앞 통로' : '뒤 통로'}로 나와 출구(${W.exitX === RIGHT ? '오른쪽' : '왼쪽'} 세로 통로) 쪽으로 걷기 시작`); }
      let rem = WALK_V * dt;
      while (rem > 0 && W.k < W.pts.length) {
        const p = W.pts[W.k], dx = p.x - ev.x, dz = p.z - ev.z, d = Math.hypot(dx, dz);
        if (d < 1e-3) { W.k++; continue; }
        // 바로 앞(0.9m)에 로봇이 서 있으면 잠시 선다 — 4초가 지나면 비켜 지나간다
        const ax = ev.x + (dx / d) * 0.9, az = ev.z + (dz / d) * 0.9;
        if (W.blockT < 4 && [...this.movers, ...this.quads].some((m) => m !== ev.escort?.q && Math.hypot(m.x - ax, m.z - az) < 0.7)) { W.blockT += dt; break; }
        W.blockT = 0; ev.heading = Math.atan2(dx, dz);
        const st = Math.min(rem, d); ev.x += (dx / d) * st; ev.z += (dz / d) * st; rem -= st; W.dist += st;
        if (st >= d) W.k++;
        if (!W.stopped && W.dist >= W.stopAt) {
          W.stopped = true; W.phase = 'stop'; W.until = this.time + 8;
          const c = [...this.processing].sort((a, b) => Math.hypot(a.x - ev.x, a.z - ev.z) - Math.hypot(b.x - ev.x, b.z - ev.z))[0];
          ev.heading = c ? Math.atan2(c.x - ev.x, c.z - ev.z) : ev.heading; W.stopName = c?.name;
          this.intruderAct(ev, `${c?.name ?? '셀'} 앞에서 멈춰 설비 쪽을 바라봄 (6초)`);
          break;
        }
      }
    }
    if (this.time - ev.trail.at(-1).t >= 1) ev.trail.push({ t: this.time, x: ev.x, z: ev.z });
    if (W.k >= W.pts.length && !W.done) { W.done = true; this.intruderAct(ev, '정밀조립Zone 밖으로 이탈'); ev.until = this.time; }
  }
  // 추적 사족보행: 정밀조립Zone 사족보행 중 가장 가까운 것(배터리 20% 이상)
  pickEscort(ev) { return this.quads.filter((k) => !k.zone && k.battery > 20).sort((a, b) => Math.hypot(a.x - ev.x, a.z - ev.z) - Math.hypot(b.x - ev.x, b.z - ev.z))[0] ?? null; }
  // 진입자 뒤쪽(출구 반대편 세로 통로 → 진입자 통로)으로 들어와 6m 뒤에서 합류한다 — 같은 통로의 앞쪽(출구 쪽)에 있으면 반대 통로로 돌아온다
  //   뒤쪽 통로가 6m가 안 되면(진입자가 통로 끝 가까이) 그 세로 통로에서 6m 떨어져 기다린다 · 합류까지 2m/s, 따라갈 때는 진입자가 지나간 길(꼭짓점)을 그대로 밟는다
  startEscort(ev, inc, q) {
    const W = ev.walk; if (!q || !W) return null;
    const az = W.az, other = az === 'F' ? 'B' : 'F', lane = W.pts[W.laneIdx], backX = W.exitX === RIGHT ? LEFT : RIGHT, sb = Math.sign(backX - lane.x) || -1;
    q.scanning = null; q.target = null;
    q.setTask(`진입자 추적 · 동선 보고 → ${ev.label}`, []);   // 이동 중이면 지금 자리에서 출발 (rebase)
    const qa = laneAisle(q.x, q.z) ?? q.loc?.aisle, behind = qa === az && (q.x - lane.x) * sb > 6, steps = [], pre = [];
    const jx = lane.x + sb * 6, onLane = (jx - backX) * sb < -1;   // 뒤쪽 6m가 통로 안인가
    let J;
    if (onLane) J = { x: jx, z: lane.z, aisle: az, name: '진입자 뒤 합류' };
    else {   // 세로 통로에서 6m 떨어져 기다린다 (로봇이 오는 쪽) — 따라갈 때 통로 모퉁이를 거쳐 진입자 통로로
      const zs = Math.sign(q.z - lane.z) || -1, zJ = lane.z + zs * 6, ja = Object.entries(AISLE).filter(([k]) => k !== 'T').sort((a, b) => Math.abs(a[1] - zJ) - Math.abs(b[1] - zJ))[0][0];
      J = { x: backX, z: zJ, aisle: ja, name: '진입자 뒤 대기 (세로 통로)' }; pre.push({ x: backX, z: lane.z });
    }
    if (!behind) {
      if (qa === az && onLane) steps.push({ go: { x: backX, z: AISLE[other], aisle: other, name: '진입자 뒤로 돌아가는 길' } });
      if (onLane) steps.push({ go: { x: backX, z: AISLE[az], aisle: az, name: '진입자 추적 합류 (세로 통로)' } });
    }
    // 합류 지점에 닿으면 「따라잡기」(chase) — 진입자가 그새 걸어갔으면 2m/s로 동선을 따라가 4m 안팎까지 좁힌 뒤에야 합류(포착)로 본다 (멀리서 「현장 도착」이라 하지 않게)
    steps.push({ go: J }, { do: () => { if (ev.escort && ev.escort.phase === 'approach') ev.escort.phase = 'chase'; } }, { until: () => ev.cleared, task: `진입자 추적 · ${ESCORT_GAP}m 거리 유지 · 행동 · 동선 보고` }, { do: () => this.escortEnd(ev) });
    q.steps = steps; q.speed0 ??= q.speed; q.speed = ESCORT_V;
    ev.responder = q.id; ev.escort = { q, phase: 'approach', j: W.laneIdx, pre, lastRep: 0, t0: this.time };
    return q;
  }
  escortJoin(ev) {
    const E = ev.escort; if (!E || E.phase === 'follow') return;
    E.phase = 'follow'; E.tJoin = this.time; E.lastRep = this.time; E.q.speed = E.q.speed0 ?? 1.2; E.joinGap = Math.round(Math.hypot(ev.x - E.q.x, ev.z - E.q.z) * 10) / 10;
    this.orch.step(ev.inc, 'exec', 'act', `${E.q.id} 현장 도착 · 진입자 포착 (거리 ${E.joinGap}m) — ${ESCORT_GAP}m 거리를 두고 추적 · 행동 · 동선 보고 시작`);
  }
  updateEscort(ev, dt) {
    const E = ev.escort; if (!E || ev.cleared) return;
    const q = E.q, W = ev.walk, gap = () => Math.hypot(ev.x - q.x, ev.z - q.z);
    if (E.phase === 'approach') {   // 합류 전에 진입자가 4m 안으로 오면 그 자리에서 바로 추적으로 (다가가지 않는다)
      if (gap() < ESCORT_GAP + 0.5) { q.path = null; q.steps = q.steps.filter((x) => !x.go); q.loc = { x: q.x, z: q.z, aisle: laneAisle(q.x, q.z) ?? W.az, name: '진입자 추적' }; this.escortJoin(ev); }
      return;
    }
    if (dt <= 0) return;
    let rem = (E.phase === 'chase' || gap() > 8 ? ESCORT_V : 1.2) * dt, moved = false, fwd = false;   // 따라잡는 동안은 2.5m/s
    while (rem > 1e-4 && gap() > ESCORT_GAP) {
      const base = E.pre?.length ? E.pre[0] : E.j < W.k ? W.pts[E.j] : { x: ev.x, z: ev.z }, WM = this.walkmap; let tgt = base;
      // 진입자가 지나간 길 · 진입자 쪽 직선이 설비를 지나면 설비를 돌아서 따라간다 (보행 가능 지도)
      if (WM) {
        const key = `${Math.round(base.x * 2)},${Math.round(base.z * 2)}`;
        if (E.altKey !== key) { E.altKey = key; E.alt = WM.crossing(q, base, 0.2, 0.2, 0.5) >= 0.3 ? WM.plan(q, base, true) ?? WM.plan(q, base) ?? [] : []; }
        while (E.alt.length && Math.hypot(E.alt[0].x - q.x, E.alt[0].z - q.z) < 0.05) E.alt.shift();
        if (E.alt.length) tgt = E.alt[0];
      }
      const dx = tgt.x - q.x, dz = tgt.z - q.z, d = Math.hypot(dx, dz);
      if (d < 1e-3) { if (E.pre?.length) { E.pre.shift(); continue; } if (E.j < W.k) { E.j++; continue; } break; }
      const st = Math.min(rem, d, gap() - ESCORT_GAP); if (st <= 1e-4) break;
      // 바로 앞에 다른 이동체가 있으면 기다린다 (가까워지는 방향일 때만 — 겹친 채 서 있지 않게 멀어지는 걸음은 그대로)
      { const nx = q.x + (dx / d) * st, nz = q.z + (dz / d) * st; if (this.movers.some((o) => { if (o === q) return false; const r = moverRadius(o) + moverRadius(q) + 0.15, d1 = Math.hypot(o.x - nx, o.z - nz); return d1 < r && d1 < Math.hypot(o.x - q.x, o.z - q.z); })) break; }
      q.x += (dx / d) * st; q.z += (dz / d) * st; q.heading = Math.atan2(dx, dz); q.dist += st; rem -= st; moved = true; fwd = true;
      if (tgt === base && st >= d - 1e-6) { if (E.pre?.length) E.pre.shift(); else if (E.j < W.k) E.j++; }
    }
    // 진입자가 4m 안으로 다가오면(처음부터 가까이 있었을 때 등) 반대쪽으로 물러선다 — 셀 · 건물 밖 · 확장 Zone으로는 물러서지 않는다
    if (!moved && gap() < ESCORT_GAP - 0.05) {
      const g0 = gap(), ux = (q.x - ev.x) / (g0 || 1), uz = (q.z - ev.z) / (g0 || 1), stp = Math.min(1.2 * dt, ESCORT_GAP - g0);
      const free = (x, z) => x > -50.2 && x < BUILDING.x1 - 1.2 && z > BUILDING.z0 + 1 && z < BUILDING.z1 - 1 && !inExtraZone({ x, z }) && !this.stations.some((st) => Math.abs(x - st.x) < 2.4 && Math.abs(z - (st.z ?? 0)) < 2.4) && (this.walkmap?.open(x, z) ?? true);
      for (const da of [0, 0.4, -0.4, 0.8, -0.8]) {
        const c = Math.cos(da), sn = Math.sin(da), vx = ux * c - uz * sn, vz = ux * sn + uz * c, nx = q.x + vx * stp, nz = q.z + vz * stp;
        if (!free(nx, nz)) continue;
        q.x = nx; q.z = nz; q.dist += stp; moved = true; E.backed = (E.backed ?? 0) + stp; break;
      }
    }
    q.moving = moved;
    if (!fwd) q.heading = Math.atan2(ev.x - q.x, ev.z - q.z);   // 서 있거나 물러설 때는 진입자 쪽을 본다
    if (E.phase === 'chase') { if (gap() <= ESCORT_GAP + 1.0) this.escortJoin(ev); else return; }   // 4m 안팎까지 좁혀야 합류 — 그 전에는 보고하지 않는다 (CCTV 추적)
    E.minGap = Math.min(E.minGap ?? 99, gap());
    if (W.phase === 'walk' && this.time - E.lastRep >= 10) {   // 10초마다 위치 · 이동 방향 보고
      E.lastRep = this.time;
      const h = ev.heading, dir = Math.abs(Math.sin(h)) > Math.abs(Math.cos(h)) ? (Math.sin(h) > 0 ? '동쪽' : '서쪽') : (Math.cos(h) > 0 ? '남쪽' : '북쪽');
      const c = [...this.processing].sort((a, b) => Math.hypot(a.x - ev.x, a.z - ev.z) - Math.hypot(b.x - ev.x, b.z - ev.z))[0];
      const where = Math.abs(ev.x - W.exitX) < 1.5 ? `${W.exitX === RIGHT ? '오른쪽' : '왼쪽'} 세로 통로` : `${W.az === 'F' ? '앞 통로' : '뒤 통로'} · ${c?.name ?? ''} 부근`;
      this.intruderAct(ev, `${where} · ${dir}으로 걷는 중 (${WALK_V}m/s · 누적 ${W.dist.toFixed(0)}m · 거리 ${gap().toFixed(1)}m 유지)`);
    }
  }
  escortEnd(ev) {
    const E = ev.escort; if (!E || E.ended) return; E.ended = true;
    const q = E.q, W = ev.walk; q.speed = q.speed0 ?? q.speed;
    q.loc = { x: q.x, z: q.z, aisle: laneAisle(q.x, q.z) ?? W?.az ?? 'F', name: '진입자 추적 종료' };   // 지금 자리에서 순찰로 돌아간다
    const dur = W ? Math.round(this.time - W.t0) : 0;
    if (E.phase !== 'follow') return this.orch.step(ev.inc, 'exec', 'act', `${q.id} 합류 전 진입자 이탈 — CCTV 추적으로 이탈 확인 (동선 ${W?.dist.toFixed(0) ?? '-'}m · ${dur}초) · 합류 취소 · 순찰 복귀`);
    this.orch.step(ev.inc, 'exec', 'act', `${q.id} 추적 종료 보고: 진입자 이탈 확인 — 동선 ${W?.dist.toFixed(0) ?? '-'}m · ${dur}초 · 멈춤 ${W?.stopped ? `1회 (${W.stopName ?? '셀'} 앞)` : '없음'} · 행동 ${ev.acts?.length ?? 0}건 · 동선 기록 ${ev.trail?.length ?? 0}점 · 최소 거리 ${(E.minGap ?? 0).toFixed(1)}m`);
  }

  // 확장 Zone(A-1·A-2) 투입구가 대상물 1개를 투입할 때 확장 선반에서 원재료 1개 · 부품 키트 1개를 꺼낸다 (zones.js) — 모자라면 false (투입 대기)
  // 피지컬AI는 부품 키트를 투입구 옆 키트 자리(zoneKits)에서 꺼낸다 — 물류 휴머노이드가 확장 선반에서 가져다 채운다 (assignKitHelpers)
  takeZoneStock(key) {
    const w = this.whZone?.[key]; if (!w) return true;
    // 원재료는 투입구 버퍼(zoneRaw — Zone 전용 AGV가 확장 선반에서 실어 옴)에서 꺼낸다
    const K = this.zoneKits, R = this.zoneRaw, ok = R[key] >= 1 && (K ? K[key] >= 1 : w.parts >= 1);
    if (ok) {
      R[key]--;
      if (K) K[key]--; else { w.parts--; this.fac?.consume(`${key}:parts`, 1, `${XWH[key].code} 투입구`); }
    }
    if (!ok && !this.zoneStarved[key]) this.log('warn', `${XWH[key].name} 자재 대기`, { obs: `투입구 원재료 ${R[key]} · ${K ? `투입구 부품 키트 ${K[key]}` : `확장 선반 부품 ${w.parts}`} · 확장 선반 원재료 ${w.raw}`, act: R[key] < 1 ? `${XWH[key].code} 전용 ${this.mode.vehicleKind === 'agv' ? 'AGV' : '지게차'} 원재료 도착까지 투입 대기` : K && K[key] < 1 ? '물류 휴머노이드 부품 키트 도착까지 투입 대기' : '입고 트럭 도착까지 투입 대기' });
    this.zoneStarved[key] = !ok;
    return ok;
  }

  // 확장 Zone 자재 공급 차질 (왼쪽 Zone 카드에서 고른 Zone의 ⛔ 자재 공급 차질): 확장 선반의 그 Zone 출고가 sec초 멈춘다 — 투입구 버퍼로 버티는 동안
  // 그 Zone 오케스트레이터가 판단: 자동화·피지컬AI는 안전재고(별도 보관) 긴급 운송 + 대체 발주로 복구 30% 단축, 레거시는 반장 확인 후 납품 재개 대기
  disruptZoneSupply(key, sec) {
    const Z = EXTRA_ZONES.find((x) => x.key === key), lab = ZONE_LABEL[key], m = this.mode, o = this.orch, k = `supply:${key}`;
    (this.zoneDisrupted ??= {})[key] = Math.max(this.zoneDisrupted[key] ?? 0, this.time + sec);
    if (o.find(k)) return o.find(k);
    const inc = o.open('supply', k, `${lab} 자재 공급 차질`, '확장 선반 (WMS)', { where: { x: Z.origin.x + Z.src.x, z: Z.origin.z + Z.src.z }, zone: key });
    const per = { flex: 35, adapt: 200 }[key] / 60, mins = () => Math.round(this.zoneRaw[key] / per);
    o.step(inc, 'field', 'detect', `WMS: 확장 선반 ${lab} 출고 중단 · 공급사 납품 지연 — 복구 예상 ${Math.round(sec / 60)}분`);
    o.step(inc, 'cell', 'self', `${lab} 투입구 자체 조치: 버퍼 원재료 ${this.zoneRaw[key]}개로 투입 유지`);
    o.later(m.agentActive ? 0.5 : m.alarmDelay, () => o.step(inc, 'cell', 'report', `상위 보고 → ${o.nameOf(inc)}: 투입구 원재료 소진 예상 약 ${mins()}분 · 복구 전 투입 정지 위험`));
    o.later(m.agentActive ? o.latency : m.alarmDelay + 5, () => {
      const left = Math.max(0, this.zoneDisrupted[key] - this.time);
      if (!m.agentActive) { o.step(inc, 'orch', 'decide', `판단(${o.nameOf(inc)}): 납품 재개 대기 · 투입 버퍼 소진 시 ${lab} 투입 정지`); return; }
      this.zoneDisrupted[key] = this.time + left * 0.7; (this.zoneSafety ??= {})[key] = true;
      o.step(inc, 'orch', 'decide', `판단(${o.nameOf(inc)}): 복구 전 투입구 재고 소진 위험 — 안전재고 긴급 운송 · 대체 발주`);
      o.step(inc, 'orch', 'command', `명령: ${lab} 전용 ${m.vehicleKind === 'agv' ? 'AGV' : '지게차'} 안전재고 긴급 운송 · 대체 발주 (복구 ${Math.round(left * 0.7 / 60)}분으로 단축)`);
    });
    this.log('warn', `${lab} 자재 공급 차질`, { obs: `확장 선반 ${lab} 출고 중단 ${Math.round(sec / 60)}분`, act: `${o.nameOf(inc)} 대응` });
    return inc;
  }
  // 공급 차질 해소 확인: 출고가 재개되고 투입구 원재료가 한 번 실을 만큼 다시 차면 인시던트 종료
  checkZoneSupply() {
    for (const key of Object.keys(this.zoneDisrupted ?? {})) {
      const inc = this.orch.find(`supply:${key}`); if (!inc) continue;
      if (this.time >= this.zoneDisrupted[key] && !inc.resumed) { inc.resumed = true; this.orch.step(inc, 'exec', 'act', `확장 선반 ${ZONE_LABEL[key]} 출고 재개 — 전용 운반 재개`); }
      if (inc.resumed && this.zoneRaw[key] >= ZONE_SRC.load) this.orch.close(inc, `${ZONE_LABEL[key]} 투입구 재고 회복 (${this.zoneRaw[key]}개) · 인시던트 종료`);
    }
  }
  // 확장 Zone 현장 이벤트 (왼쪽 Zone 카드에서 고른 Zone의 ⚠ 현장 이벤트): 그 Zone 영역 안 통로 바닥(셀·투입구·적재장 위 제외) 아무 곳
  injectZoneEvent(key, type) {
    const Z = EXTRA_ZONES.find((x) => x.key === key), r = zoneRect(Z, 0), types = Object.keys(FIELD_EVENTS);
    type ??= types[Math.floor(this.evRand() * types.length)];
    const blocks = [...Object.values(Z.cells).map((c) => ({ x: Z.origin.x + c.x, z: Z.origin.z + c.z, h: c.type === 'mill5' || c.type === 'turn' ? 4.6 : 3.0 })), { x: Z.origin.x + Z.src.x, z: Z.origin.z + Z.src.z, h: 3.8 }, { x: Z.origin.x + Z.sink.x, z: Z.origin.z + Z.sink.z, h: 2.6 }];
    for (let k = 0; k < 80; k++) {
      const x = r.x0 + 1 + this.evRand() * (r.x1 - r.x0 - 2), z = r.z0 + 1 + this.evRand() * (r.z1 - r.z0 - 2);
      if (blocks.some((b) => Math.abs(x - b.x) < 3.0 && Math.abs(z - b.z) < b.h)) continue;
      if (this.walkmap && !this.walkmap.free(x, z)) continue;   // 설비 형상 위(셀 밖으로 나온 가공기 · 부스 안)에는 만들지 않는다 — 처리하러 간 로봇이 설비 안에 서게 된다
      return this.injectFieldEvent(type, x, z);
    }
    return null;
  }
  // 확장 Zone 전용 AGV(레거시는 유인 지게차): 투입구 원재료(+운반 중)가 한 번 실을 만큼 비면 확장 선반 동쪽 면 원재료 열에서 싣고 와 투입구 북쪽에 내린다
  assignZoneVehicles() {
    const m = this.mode;
    for (const v of this.vehicles) {
      if (!v.zone || !v.idle || v.outOfService || (m.batteryDrain && v.battery < (m.chargeAt ?? 0) * 0.6)) continue;
      const key = v.zone, w = this.whZone[key], F = ZONE_FAC[key], code = XWH[key].code;
      const halted = this.zoneDisrupted?.[key] > this.time, safety = halted && this.zoneSafety?.[key];   // 공급 차질: 확장 선반 출고 중단 — 안전재고 긴급 운송 1회만
      if (this.zoneRaw[key] + this.zoneRawIn[key] > ZONE_SRC.cap - ZONE_SRC.load || (halted && !safety) || (!safety && w.raw < 1)) continue;
      if (safety) this.zoneSafety[key] = false;
      const pick = { ...(v.kind === 'forklift' ? MINILOAD_OUTS.x.find((o) => o.keys[0] === `${key}:raw`).fork : zoneRawPick(key)), aisle: 'F', name: `확장 선반 ${code} 원재료 출고` }, face = v.kind === 'forklift' ? -Math.PI / 2 : null;
      v.setTask(`${code} 원재료 운반`, [
        { go: pick },
        { wait: xferWait(v), face, done: () => { const n = Math.min(ZONE_SRC.load, safety ? ZONE_SRC.load : w.raw, ZONE_SRC.cap - this.zoneRaw[key] - this.zoneRawIn[key]); if (!safety) { w.raw -= n; if (n) this.fac?.consume(`${key}:raw`, n, `${code} 투입구`); } this.zoneRawIn[key] += n; v.load = { type: 'raw', n, safety }; } },
        { go: F.agvDrop },
        { wait: 4, done: () => { const n = v.load?.n ?? 0, sf = v.load?.safety; this.zoneRaw[key] = Math.min(ZONE_SRC.cap, this.zoneRaw[key] + n); this.zoneRawIn[key] -= n; v.load = { type: 'empty', n: 1 }; this.stats.emptyReturns = (this.stats.emptyReturns ?? 0) + 1; this.stats.zoneTrips = (this.stats.zoneTrips ?? 0) + 1; if (sf) this.orch.step(this.orch.find(`supply:${key}`), 'exec', 'act', `${v.id} 안전재고 ${n}개 ${ZONE_LABEL[key]} 투입구 도착 (재고 ${this.zoneRaw[key]}개)`); } },
        { go: pick }, { wait: 2, face, done: () => { v.load = null; } },   // 빈 용기(패널 랙 · 트레이 팔레트)를 확장 선반 출고 자리로 되돌림
        { go: v.home },   // 내려놓은 자리(Zone AMR 투입 경로 옆)에 서 있지 않고 충전 자리로 — 다음 운반도 바로 옆 확장 선반에서 시작한다
      ]);
    }
  }
  // 확장 Zone 물류 휴머노이드: 투입구 부품 키트가 재주문점 이하이면 자기 Zone 휴머노이드 1대가 확장 선반 출고 자리에서 키트를 꺼내 투입구 옆 키트 자리에 놓는다
  assignKitHelpers() {
    if (!this.zoneKits) return;
    for (const key of Object.keys(this.zoneKits)) {
      if (this.zoneKits[key] > ZONE_KIT.reorder || this.helpers.some((h) => h.zone === key && h.kitRun)) continue;
      const h = this.helpers.find((k) => k.zone === key && k.idle && k.battery >= BATTERY.humanoid.low); if (!h) continue;
      const F = ZONE_FAC[key], code = XWH[key].code;
      h.kitRun = true;
      h.setTask(`${code} 부품 키트 보충 → ${code} 투입구`, [
        { go: { ...KIT_PICK, name: '확장 선반 출고 자리' }, via: [{ x: LOC.WH_LANE_OUT, z: h.home.z - 1.1 }, { x: LOC.WH_LANE_OUT, z: LOC.WH_TOP_Z }] },   // 도크 앞 → 서쪽 진출입 줄로 위쪽 도크 묶음을 비켜 북쪽 → 확장 선반 동쪽 면 출고 자리
        { wait: 4, done: () => { const n = Math.min(ZONE_KIT.carry, ZONE_KIT.cap - this.zoneKits[key], this.whZone[key].parts); this.whZone[key].parts -= n; h.carry = n; if (n) this.fac?.consume(`${key}:parts`, n, `${code} 투입구`); } },
        { go: F.kitSpot },
        { wait: 3, done: () => { this.zoneKits[key] = Math.min(ZONE_KIT.cap, this.zoneKits[key] + (h.carry || 0)); h.carry = false; this.stats.kitRuns = (this.stats.kitRuns ?? 0) + 1; } },
        { go: h.home },
        { do: () => { h.kitRun = false; } },
      ]);
    }
  }
  // 확장 Zone 셀: 가동 중 마모 → 건강도가 떨어질수록 고장 확률 상승 (정밀조립Zone 셀과 같은 식) · 수리·정비 진행
  // 셀이 가동 중인지는 zones.js가 알려 준다 (zonesLive) — 화면 없는 시뮬레이션은 평균 가동률 60%로 본다
  // 자동화·피지컬AI는 IoT 건강도로 예지정비 요청 (정밀조립Zone은 에이전트가 하는 일)
  updateZoneCells(dt) {
    const m = this.mode, K = this.cmd;
    for (const st of this.zoneCells) {
      if (st.state === 'DOWN' || st.state === 'MAINT') {
        if (st.state === 'DOWN') st.c.down += dt; else st.c.maint += dt;
        if (st.techOnSite && !K.estopAll) { st.repairRemaining -= dt; if (st.repairRemaining <= 0) this.finishRepair(st); }
        continue;
      }
      const u = this.zonesLive ? (st.busy ? 1 : 0) : 0.6;
      if (!u || K.estopAll || K.pstopAll) continue;
      st.health = Math.max(0, st.health - (st.def.wear * m.wearMul / st.def.cycle) * u * dt);
      if (this.zrand() < this.hazard(st) * u * dt) { this.fail(st); continue; }
      if (m.pmEnabled && m.agentActive && !st.request && st.health < m.pmThreshold && this.requestTech(st, 'pm'))
        this.log('plan', `${st.name} 예지정비`, { obs: `IoT 건강도 ${st.health.toFixed(0)}%`, act: `${ZONE_LABEL[st.zone]} 정비실 인력 배정` });
    }
  }
  // 정비 지연 감시 (1초마다): 고장 셀 · 정비 요청이 진행되지 않으면 이유를 찾아, 이유가 8초(발견·보고 단계는 30초) 넘게 이어지면
  // 그 고장 인시던트 타임라인과 이벤트 로그에 남기고 셀 정보 창에 보인다(st.stallReason) — 이유가 바뀌면 다시 남기고, 진행되기 시작하면 '지연 해소'
  watchMaintenance() {
    if (this.time - (this._mwLast ?? -9) < 1) return; this._mwLast = this.time;
    for (const st of [...this.processing, ...this.zoneCells]) {
      if (st.state !== 'DOWN' && !(st.request && !st.request.self)) { if (st._stall) { st._stall = null; st.stallReason = null; } continue; }
      const r = this.maintStall(st), inc = this.orch.find(`fail:${st.id}`);
      if (!r) {
        if (st._stall?.logged) { this.log('ok', `${st.name} 정비 지연 해소`, { obs: `${Math.round(this.time - st._stall.t0)}초 지연 — ${st._stall.text}`, act: st.techOnSite ? '수리·정비 진행' : '정비 인력 이동 재개' }); if (inc) this.orch.step(inc, 'exec', 'act', `지연 해소 — ${st.techOnSite ? '수리 진행' : '이동 재개'}`); }
        st._stall = null; st.stallReason = null; continue;
      }
      if (st._stall?.key !== r.key) st._stall = { key: r.key, text: r.text, t0: this.time, logged: false };
      st._stall.text = r.text;
      if (!st._stall.logged && this.time - st._stall.t0 >= (r.slow ? 30 : 8)) {
        st._stall.logged = true; st.stallReason = r.text; this.stats.maintStalls = (this.stats.maintStalls ?? 0) + 1;
        this.log('warn', `${st.name} 정비 지연`, { obs: r.text, act: r.act });
        if (inc) this.orch.step(inc, 'orch', 'decide', `⚠ 정비 지연 사유: ${r.text}${r.act ? ` → ${r.act}` : ''}`);
      } else if (st._stall.logged) st.stallReason = r.text;
    }
  }
  // 고장·정비가 지금 진행되지 않는 이유 (진행 중이면 null): 명령 정지 → 발견·보고 → 배정 → 정비 인력 이동 순으로 본다
  maintStall(st) {
    const K = this.cmd, req = st.request, m = this.mode, nm = (t) => t.id, task = (t) => (t.task ? t.task.replace(/\s*\(.*\)$/, '') : '대기');
    if (K.estopAll) return { key: 'estop', text: '전체 비상정지 발령 중 — 정비 인력·수리 모두 정지', act: '명령 센터에서 비상정지 리셋' };
    if (K.pstopAll) return { key: 'pstop', text: '전체 보호정지 발령 중 — 정비 인력 이동 정지', act: '명령 센터에서 보호정지 해제' };
    if (!st.zone && K.locked(st)) return { key: 'cellstop', text: '셀 비상정지 명령 중 — 수리 멈춤', act: '명령 센터에서 셀 리셋' };
    if (st.techOnSite) return null;
    if (!req) return st.state === 'DOWN' ? { key: 'report', slow: true, text: m.agentActive ? '고장 보고 → 오케스트레이터 판단 대기' : '고장 발견 · 정비반 호출 대기 (작업자 보고)', act: null } : null;
    if (this.time < req.readyAt) return { key: 'call', slow: true, text: '정비반 호출 대기 (작업자 발견·반장 판단 지연)', act: null };
    if (!req.tech) {
      if (req.kind !== 'repair' && req.deferred) return { key: 'p1', text: '화재·인명(P1) 대응 중 — 같은 Zone 예지정비·재보정 보류', act: '안전 확보 뒤 자동 배정' };
      const zk = st.zone ?? 'main', pool = this.techs.filter((t) => (t.zone ?? 'main') === zk);
      return { key: 'none', text: `배정할 정비 인력 없음 — ${pool.map((t) => `${nm(t)} ${task(t)}`).join(' · ') || '정비 인력 없음'}`, act: req.kind === 'repair' ? '예지정비로 가던 인력 전환 · 20초 뒤 다른 Zone 오케스트레이터에 지원 요청' : '앞선 작업이 끝나면 배정' };
    }
    const t = req.tech;
    if (t.job && t.job.req !== req && t.job.ev) return { key: 'diverted', text: `${nm(t)} 현장 이벤트(${t.job.label ?? '이벤트'}) 대응으로 전환 — 처리 후 이어서`, act: null };
    if (t.hzWait) return { key: 'hazard', text: `${nm(t)} 진로 위 현장 이벤트(${t.hzWait.ev?.label ?? '현장 이벤트'}) 앞에서 해결 대기`, act: '현장 이벤트 처리 (대응 로봇 출동·해소 확인)' };
    if (K.evac) return { key: 'evac', text: `대피 명령 중 — ${nm(t)} 대피`, act: '대피 해제' };
    if (t.swapping || t.task === '배터리 팩 교체') return { key: 'battery', text: `${nm(t)} 배터리 팩 교체 중`, act: null };
    if (/보관대 차례 대기/.test(t.task ?? '')) return { key: 'tool', text: `${nm(t)} 공구 보관대 차례 대기`, act: null };
    if (t.blockedOn && !t.moving) return { key: `block:${t.blockedOn.id}`, text: `${nm(t)} 통행 정체 — ${t.blockedOn.id}에 막힘`, act: '양보·우회 (10초 넘으면 우선 통행)' };
    return null;
  }
  zoneCell(key, id) { return this.zoneCells.find((c) => c.zone === key && c.cellId === id); }

  // ── 물류 작업 ─────────────────────────────
  // 자재창고 원자재 출고 자리: AGV는 컨베이어 옆(롤러 이재) · 유인 지게차는 컨베이어를 보고 포크로 (MINILOAD_OUTS fork)
  whPick(v) { return v.kind === 'forklift' ? [{ ...LOC.WH, ...MINILOAD_OUTS.wh[0].fork }, -Math.PI / 2] : [LOC.WH, null]; }
  dispatchSupply(v) {
    this.inboundRaw += PALLET_RAW;
    const [at, face] = this.whPick(v);
    v.setTask('자재 공급', [
      { go: at },
      { until: () => this.time >= this.supplyDisruptedUntil, task: '출고 대기 (공급 차질)', face },
      { until: () => this.whRaw > 0, task: '창고 재고 대기 (입고 트럭 대기)', face },
      { wait: xferWait(v), face, done: () => { const n = Math.min(PALLET_RAW, this.whRaw); this.whRaw -= n; v.load = { type: 'raw', n }; this.fac?.consume('raw', n, '투입구 (투입 로봇셀)'); } },
      { go: this.loc.SRC },
      { wait: 4, done: () => {
        const n = v.load?.n ?? PALLET_RAW;
        this.rawStock = Math.min(RAW_CAP, this.rawStock + n);
        this.inboundRaw -= PALLET_RAW; this.stats.supplyTrips++;
        v.load = { type: 'empty', n: 1 }; this.stats.emptyReturns = (this.stats.emptyReturns ?? 0) + 1;   // 꽉 찬 용기를 내려놓고 빈 용기(회수 용기)를 싣는다
      } },
      { go: at },   // 빈 용기를 자재창고 출고 자리로 되돌림 — 다음 공급도 여기서 시작
      { wait: 2, face, done: () => { v.load = null; } },
    ]);
  }
  // 안전재고 긴급 운송 — 창고 내 별도 보관분이라 출고 중단과 무관하게 실을 수 있다
  dispatchSafety(v, n) {
    this.safetyStock -= n; this.inboundRaw += n;
    const [at, face] = this.whPick(v);
    v.setTask('안전재고 긴급 운송', [
      { go: at },
      { wait: xferWait(v), face, done: () => { v.load = { type: 'raw', n }; } },
      { go: this.loc.SRC },
      { wait: 4, done: () => {
        this.rawStock = Math.min(RAW_CAP, this.rawStock + n); this.inboundRaw -= n; v.load = null; this.stats.supplyTrips++;
        const inc = this.orch.find('supply'); this.orch.step(inc, 'exec', 'act', `${v.id} 안전재고 ${n}개 투입구 도착 (재고 ${this.rawStock}개)`);
      } },
    ]);
  }
  dispatchCharge(v) { v.setTask('충전', [{ go: v.home }, { charge: true }]); }

  disruptSupply(sec) {
    this.supplyDisruptedUntil = Math.max(this.supplyDisruptedUntil, this.time + sec);
    const o = this.orch;
    if (o.find('supply')) return;
    const inc = o.open('supply', 'supply', '자재 공급 차질', '자재창고', { where: { x: -48, z: 31 } });   // 창고·입고 도크 상공
    o.step(inc, 'field', 'detect', `창고 출고 중단·공급사 납품 지연 감지 (WMS) — 입고 트럭 미도착, 복구 예상 ${Math.round(sec / 60)}분`);
    o.step(inc, 'cell', 'self', `투입 스테이션 자체 조치: 버퍼 재고 ${this.rawStock}개로 투입 유지`);
    o.later(0.5, () => o.step(inc, 'cell', 'report', `상위 보고: 재고 소진 예상 ${Math.round(this.rawStock * this.releaseInterval / 60)}분 · 라인 정지 위험`));
    if (!this.mode.agentActive) o.later(o.latency, () => { o.step(inc, 'orch', 'decide', '판단(작업반장): 대체 자재 수배 필요'); o.step(inc, 'orch', 'command', '명령: 구매 담당 전화 수배 · 지게차 대기'); });
  }
  // 운영 에이전트가 공급 차질에 대응했을 때 (판단·명령 단계로 기록)
  supplyCommand(act) {
    const o = this.orch, inc = o.find('supply'); if (!inc) return;
    o.later(Math.max(0, o.latency - 0.5), () => {
      o.step(inc, 'orch', 'decide', `판단(${o.nameOf(inc)}): 공급 복구 전 재고 소진 — 라인 정지 회피 필요`);
      o.step(inc, 'orch', 'command', `명령: ${act ?? 'SCM 대체 발주 · AGV 우선 배차'}`);
      o.step(inc, 'exec', 'act', 'AGV 안전재고 운송 출발 · 다른 AGV는 창고에서 출고 대기');
    });
  }
  get supplyDisrupted() { return this.time < this.supplyDisruptedUntil; }
  // 경보 표시용: 출고 재개 후에도 자재가 투입구에 도착할 때까지 공급 차질로 본다
  get supplyAlarm() { return this.supplyDisrupted || !!this.orch.find('supply'); }

  // ── 에너지 ─────────────────────────────
  accountEnergy(dt) {
    const m = this.mode;
    let kw = m.lightingKW + m.hvacKW + 2 + 2; // 조명 + 공조 + 투입/적재 설비
    for (const st of this.processing) {
      const d = st.def;
      if (st.state === 'BUSY') kw += d.busyKW;
      else if (st.state === 'DOWN' || st.state === 'MAINT') kw += d.idleKW * 0.5;
      else kw += st.powerSave ? d.idleKW * 0.3 : d.idleKW;
    }
    kw += this.conveyors.length * 0.5;
    for (const v of this.vehicles) {
      if (v.kind === 'forklift') kw += v.moving ? 6 : 0.3;
      else kw += v.charging ? 3 : v.moving ? 1.2 : 0.1;
    }
    for (const t of [...this.techs, ...this.helpers]) if (t.kind === 'humanoid') kw += t.moving ? 0.6 : 0.15;
    for (const q of this.quads) kw += q.moving ? 0.35 : q.scanning ? 0.2 : 0.05;
    for (const c of this.carriers) kw += c.state === 'line' || c.moving ? 0.6 : 0.1;
    this.powerKW = kw;
    this.stats.energy += (kw * dt) / 3600;
  }

  // ── 상태 평가 / KPI ─────────────────────────────
  assess(st) {
    const m = this.mode;
    const cyc = st.def.cycle * m.cycleMul;
    const rate = st.def.wear * m.wearMul * (60 / cyc) * Math.max(0.3, st.ema);   // 건강도 %/분
    const rul = Math.max(0, (st.health - 30) / Math.max(0.05, rate));
    const risk10 = 1 - Math.exp(-this.hazard(st) * 600 * Math.max(0.3, st.ema));
    const cpk = 1.67 / (1 + st.drift * 1.5);
    return { rul, risk10, cpk, util: st.c.busy / Math.max(1, this.time) };
  }

  kpi() {
    const t = Math.max(1, this.time), s = this.stats;
    const out = s.good + s.escaped;
    const inspected = out + s.rejected;
    const A = 1 - this.processing.reduce((a, st) => a + (st.c.down + st.c.maint) / t, 0) / this.processing.length;
    const Q = inspected ? s.good / inspected : 1;
    const OEE = Math.min(1, (s.good * this.idealCycle) / t);
    const P = A * Q > 0 ? Math.min(1, OEE / (A * Q)) : 0;
    let uphRecent = out / (t / 3600);
    const h = this.history;
    for (let i = 0; i < h.length; i++) {
      if (h[i].t >= this.time - 600) {
        const dtH = (this.time - h[i].t) / 3600;
        if (dtH > 60 / 3600) uphRecent = (out - h[i].out) / dtH;
        break;
      }
    }
    return {
      t, out, good: s.good, uph: out / (t / 3600), uphRecent, A, P, Q, OEE,
      wip: this.wip(), avgWip: s.wipInt / t, energy: s.energy, kwhPerUnit: out ? s.energy / out : 0,
      powerKW: this.powerKW, failures: s.failures, pm: s.pm, cal: s.cal, rejected: s.rejected, escaped: s.escaped,
      ppm: out ? (s.escaped / out) * 1e6 : 0, people: this.peopleOnSite(), shipped: s.shipped,
      raw: this.rawStock, fg: this.fgStock,
      impact: this.impact?.report(0),   // 원인별 손실: UPH·OEE(%p)·WIP·전력 (impact.js)
    };
  }
}
