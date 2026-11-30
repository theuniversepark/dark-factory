// 토리(공장장) 녹음 음성 만들기 — 안내 문장(js/tori.js narration())을 남성 신경망 음성으로 MP3를 만들어 둔다
//   한국어 ko-KR-InJoonNeural → assets/tori/voice/<해시>.mp3 · 영어(js/tori-en.js) en-US-AndrewNeural → assets/tori/voice/en/<해시>.mp3
// 지금은 edge-tts(Edge 브라우저 읽기 기능의 ko-KR-InJoonNeural · 키 없음 · 비공식 사용)로 만든다 — 정식 서비스(Azure Speech · 네이버 클로바 보이스 · Google TTS)로 바꾸려면 synth()만 바꾼다
// 실행: npm run tori:voice   (두 언어 모두 · TORI_LANG=ko 또는 en으로 하나만)   (edge-tts 필요: python3 -m venv outputs/tts-venv && outputs/tts-venv/bin/pip install edge-tts)
// 이미 있는 파일은 건너뛰고, 쓰지 않는 파일은 지운다 · 목록은 index.json (토리가 읽음)
import { narration, speakText, voiceKey, MENU_VOICE } from '../js/tori.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';

const BIN = process.env.EDGE_TTS ?? path.resolve(import.meta.dirname, '../outputs/tts-venv/bin/edge-tts');
const LANGS = { ko: { dir: '', voice: process.env.TORI_VOICE ?? 'ko-KR-InJoonNeural', rate: '+4%' }, en: { dir: 'en', voice: process.env.TORI_VOICE_EN ?? 'en-US-AndrewNeural', rate: '+0%' } };

for (const lang of process.env.TORI_LANG ? [process.env.TORI_LANG] : Object.keys(LANGS)) {
  const { dir, voice: VOICE, rate } = LANGS[lang], DIR = path.resolve(import.meta.dirname, '../assets/tori/voice', dir);
  fs.mkdirSync(DIR, { recursive: true });
  // 메뉴 인사(방문 환영 인사)는 더 자연스러운 낭독 음성으로 따로 — ko-KR-HyunsuMultilingualNeural (TORI_VOICE_MENU로 바꿈)
  // edge-tts는 한 번에 빠르기 · 높낮이 · 크기를 하나씩만 줄 수 있어, 마디마다 따로 만들어 ffmpeg로 잇는다 — 전체를 밝고 씩씩한 톤(높낮이 · 크기를 올림)으로, 환영 인사는 가장 밝게 · 배경 설명은 빠르게, 강조할 마디는 조금 느리고 또렷하게(크게 · 높게), 마디 사이 쉼(ms)도 여기서 정한다
  //   [읽을 글, 빠르기, 높낮이, 크기, 뒤 쉼(ms)] — 이어 붙인 글이 MENU_VOICE 읽을 글과 같아야 한다(아래에서 확인)
  const MENU = { text: speakText(MENU_VOICE, 'ko'), voice: process.env.TORI_VOICE_MENU ?? 'ko-KR-HyunsuMultilingualNeural', parts: [
    ['시장님, 안녕하십니까!', '+18%', '+26Hz', '+40%', 260],   // 환영 — 매우 밝고 씩씩하게(가장 높고 크게)
    ['모두의 에이아이 팩토리 공장장, 토리입니다!', '+20%', '+20Hz', '+35%', 320],   // 자신 있게 맺음
    ['바쁘신 일정 중에도 캠틱 종합기술원을 찾아 주셔서,', '+22%', '+16Hz', '+25%', 140],
    ['진심으로 환영하고 감사드립니다!', '+14%', '+24Hz', '+40%', 440],   // 환영 · 강조
    ['지금 보시는 화면은,', '+22%', '+14Hz', '+25%', 150],
    ['피지컬 에이아이 실증 다크 팩토리입니다.', '+14%', '+18Hz', '+35%', 380],   // 강조
    ['레거시 공장은, 사람이 일하고 사람이 판단합니다.', '+26%', '+10Hz', '+20%', 260],
    ['자동화 공장은 로봇이 일하지만, 판단은 여전히 사람의 목십니다.', '+26%', '+10Hz', '+20%', 340],
    ['다크 팩토리는 한 걸음 더 나아가,', '+18%', '+18Hz', '+30%', 220],
    ['에이아이가 스스로 보고 판단하고, 로봇이 직접 해결합니다!', '+12%', '+20Hz', '+40%', 400],   // 가장 강조 — 힘주어 맺음
    ['그래서 불을 꺼도 이십사 시간 멈추지 않고,', '+16%', '+16Hz', '+30%', 170],   // 강조
    ['사람은 더 안전하고 가치 있는 일을 맡게 됩니다.', '+22%', '+12Hz', '+22%', 360],
    ['캠틱은 이 미래 공장을 디지털 트윈으로 먼저 실증해,', '+24%', '+12Hz', '+25%', 170],
    ['전주시의 제조 현장으로 넓혀 가겠습니다!', '+14%', '+20Hz', '+40%', 340],   // 다짐 — 힘주어 맺음
    ['감사합니다!', '+14%', '+22Hz', '+35%', 0],
  ] };
  if (lang === 'ko' && MENU.parts.map((p) => p[0]).join(' ') !== MENU.text) throw new Error('메뉴 인사 마디(MENU.parts)가 MENU_VOICE 읽을 글과 다릅니다:\n' + MENU.parts.map((p) => p[0]).join(' ') + '\n' + MENU.text);
  const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';
  const SENT_BREATH = 280;   // 문장이 끝난(마침표 · 느낌표) 뒤에는 반 호흡(ms) 더 쉬고 다음 문장으로
  const tts = (text, out, v, r, pitch, vol) => execFileSync(BIN, ['--voice', v, `--rate=${r}`, ...(pitch ? [`--pitch=${pitch}`] : []), ...(vol ? [`--volume=${vol}`] : []), '--text', text, '--write-media', out], { stdio: 'pipe' });
  const synthMenu = (out) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tori-menu-'));
    const shift = Number(process.env.TORI_RATE_MENU_SHIFT ?? 0), rs = (r) => { const n = parseInt(r, 10) + shift; return `${n < 0 ? '' : '+'}${n}%`; };   // 음성마다 기본 빠르기가 달라 전체를 한꺼번에 늦추거나 당길 때 (%p)
    const files = MENU.parts.map(([t, r, p, v], k) => { const f = path.join(tmp, `${k}.mp3`); tts(t, f, MENU.voice, rs(r), p, v); return f; });
    // 마디마다 앞뒤 무음을 걷어 내고 정한 쉼만 붙여 잇는다 · 끝에 저음 · 또렷함(3kHz) 보강 + 압축 + 음량 맞춤(−14 LUFS)으로 소리를 단단하고 크게(자신 있는 발성)
    const trim = 'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,areverse';
    const chain = files.map((_, k) => `[${k}:a]aresample=24000,${trim},apad=pad_dur=${((MENU.parts[k][4] + (k < files.length - 1 && /[.!?]$/.test(MENU.parts[k][0]) ? SENT_BREATH : 0)) / 1000).toFixed(3)}[a${k}]`).join(';');
    execFileSync(FFMPEG, ['-y', '-v', 'error', ...files.flatMap((f) => ['-i', f]), '-filter_complex', `${chain};${files.map((_, k) => `[a${k}]`).join('')}concat=n=${files.length}:v=0:a=1,equalizer=f=180:t=q:w=1:g=2,equalizer=f=3200:t=q:w=1.2:g=3.5,acompressor=threshold=-22dB:ratio=4:attack=6:release=100:makeup=3,loudnorm=I=-14:TP=-1.5:LRA=9,aresample=24000[o]`, '-map', '[o]', '-ac', '1', '-ar', '24000', '-b:a', '48k', out], { stdio: 'pipe' });
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  const synth = (text, out) => (lang === 'ko' && text === MENU.text ? synthMenu(out) : tts(text, out, VOICE, rate));
  const list = [...new Set(narration(lang))], keys = [];
  let made = 0;
  for (const t of list) {
    const k = voiceKey(t, lang), f = path.join(DIR, `${k}.mp3`); keys.push(k);
    if (fs.existsSync(f) && !process.env.FORCE) continue;
    synth(speakText(t, lang), f); made++;
    process.stdout.write(`  ${lang} ${k}  ${speakText(t, lang).slice(0, 40)}…\n`);
  }
  for (const f of fs.readdirSync(DIR)) if (f.endsWith('.mp3') && !keys.includes(f.slice(0, -4))) { fs.rmSync(path.join(DIR, f)); console.log('  지움', lang, f); }
  fs.writeFileSync(path.join(DIR, 'index.json'), JSON.stringify(keys));
  const bytes = fs.readdirSync(DIR).filter((f) => f.endsWith('.mp3')).reduce((a, f) => a + fs.statSync(path.join(DIR, f)).size, 0);
  console.log(`[${lang}] 문장 ${list.length}개 · 새로 만듦 ${made} · ${VOICE} · 합계 ${(bytes / 1048576).toFixed(1)}MB`);
}
