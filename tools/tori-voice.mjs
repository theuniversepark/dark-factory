// 주리(공장장) 녹음 음성 만들기 — 안내 문장(js/tori.js narration())을 신경망 음성으로 MP3를 만들어 둔다
//   한국어 en-US-AvaMultilingualNeural(밝은 여성 아나운서 톤 · 다국어 음성이 한국어를 읽음) → assets/tori/voice/<해시>.mp3 · 영어(js/tori-en.js) en-US-AndrewNeural → assets/tori/voice/en/<해시>.mp3
//   한국어는 문장마다 따로 만들어 ffmpeg로 잇는다 — 문장이 끝난 뒤(마침표 · 느낌표 · 물음표) 반 호흡 더 쉬고 다음 문장으로 · 끝에 음량 맞춤(−15 LUFS). ffmpeg 필요
// 지금은 edge-tts(Edge 브라우저 읽기 기능 · 키 없음 · 비공식 사용)로 만든다 — 정식 서비스(Azure Speech · 네이버 클로바 보이스 · Google TTS)로 바꾸려면 tts()만 바꾼다
// 실행: npm run tori:voice   (두 언어 모두 · TORI_LANG=ko 또는 en으로 하나만 · FORCE=1이면 있는 파일도 다시)   (edge-tts 필요: python3 -m venv outputs/tts-venv && outputs/tts-venv/bin/pip install edge-tts)
// 이미 있는 파일은 건너뛰고, 쓰지 않는 파일은 지운다 · 목록은 index.json (주리가 읽음)
import { narration, speakText, voiceKey, MENU_VOICE, GREET_LEAD } from '../js/tori.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';

const BIN = process.env.EDGE_TTS ?? path.resolve(import.meta.dirname, '../outputs/tts-venv/bin/edge-tts');
const LANGS = { ko: { dir: '', voice: process.env.TORI_VOICE ?? 'en-US-AvaMultilingualNeural', rate: process.env.TORI_RATE ?? '+10%', pitch: process.env.TORI_PITCH ?? '+6Hz', split: true }, en: { dir: 'en', voice: process.env.TORI_VOICE_EN ?? 'en-US-AndrewNeural', rate: '+0%' } };
const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';
const SENT_GAP = Number(process.env.TORI_SENT_GAP ?? 680);   // 문장 사이 쉼(ms) — 이 음성이 한 번에 읽을 때 두는 쉼(약 0.42초)에 반 호흡(약 0.26초)을 더함

for (const lang of process.env.TORI_LANG ? [process.env.TORI_LANG] : Object.keys(LANGS)) {
  const { dir, voice: VOICE, rate, pitch, split } = LANGS[lang], DIR = path.resolve(import.meta.dirname, '../assets/tori/voice', dir);
  fs.mkdirSync(DIR, { recursive: true });
  const tts = (text, out) => { for (let n = 0; ; n++) { try { execFileSync(BIN, ['--voice', VOICE, `--rate=${rate}`, ...(pitch ? [`--pitch=${pitch}`] : []), '--text', text, '--write-media', out], { stdio: 'pipe', timeout: 60000 }); if (fs.statSync(out).size > 0) return; throw new Error('빈 파일'); } catch (e) { if (n >= 4) throw e; execFileSync('sleep', [String(2 + n * 3)]); } } };   // 가끔 끊기는 연결은 다시 시도
  // 문장마다 만들어 앞뒤 무음을 걷어 내고 SENT_GAP만큼 띄워 잇는다 (문장 안 쉼표 쉼은 음성 그대로)
  const synthSplit = (text, out) => {
    const parts = text.split(/(?<=[.!?])\s+/).filter(Boolean), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tori-voice-'));
    const files = parts.map((t, k) => { const f = path.join(tmp, `${k}.mp3`); tts(t, f); return f; });
    const trim = 'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,areverse';
    const chain = files.map((_, k) => `[${k}:a]aresample=24000,${trim}${k < files.length - 1 ? `,apad=pad_dur=${(SENT_GAP / 1000).toFixed(3)}` : ''}[a${k}]`).join(';');
    execFileSync(FFMPEG, ['-y', '-v', 'error', ...files.flatMap((f) => ['-i', f]), '-filter_complex', `${chain};${files.map((_, k) => `[a${k}]`).join('')}concat=n=${files.length}:v=0:a=1,loudnorm=I=-15:TP=-1.5:LRA=11,aresample=24000[o]`, '-map', '[o]', '-ac', '1', '-ar', '24000', '-b:a', '48k', out], { stdio: 'pipe' });
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  const synth = (text, out) => (split ? synthSplit(text, out) : tts(text, out));
  const list = [...new Set(narration(lang))], keys = [];
  let made = 0;
  for (const t of list) {
    const k = voiceKey(t, lang), f = path.join(DIR, `${k}.mp3`); keys.push(k);
    if (fs.existsSync(f) && !process.env.FORCE) continue;
    synth(speakText(t, lang), f); made++;
    if (lang === 'ko' && t === MENU_VOICE && GREET_LEAD > 0) {   // 환영 인사: 맨 앞에 무음 — 음향 장치가 깨어나는 동안 첫 음절이 잘리지 않게
      const tmp = f + '.lead.mp3'; execFileSync(FFMPEG, ['-y', '-v', 'error', '-i', f, '-af', `adelay=${Math.round(GREET_LEAD * 1000)}:all=1`, '-ac', '1', '-ar', '24000', '-b:a', '48k', tmp], { stdio: 'pipe' }); fs.renameSync(tmp, f);
    }
    process.stdout.write(`  ${lang} ${k}  ${speakText(t, lang).slice(0, 40)}…\n`);
  }
  for (const f of fs.readdirSync(DIR)) if (f.endsWith('.mp3') && !keys.includes(f.slice(0, -4))) { fs.rmSync(path.join(DIR, f)); console.log('  지움', lang, f); }
  fs.writeFileSync(path.join(DIR, 'index.json'), JSON.stringify(keys));
  // 입 모양: 녹음마다 소리 크기를 1/30초 간격 0~9로 (lips.json) — 주리가 말할 때 이 값만큼 입을 벌린다 (js/tori.js frame)
  const lips = {};
  for (const k of keys) {
    const pcm = execFileSync(FFMPEG, ['-v', 'error', '-i', path.join(DIR, `${k}.mp3`), '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], { maxBuffer: 256 << 20 });
    // 창(1/30초)마다 ① 소리 크기 ② 음색 — 높은 소리 비율(차분 에너지 ÷ 전체 에너지: 「이 · 에」는 높고 「오 · 우」는 낮다) → 입을 옆으로 벌릴지 오므릴지
    const N = 267, rms = [], tilt = [];
    for (let o = 0; o + 1 < pcm.length; o += N * 2) { let e = 0, d = 0, n = 0, pv = 0; for (let i = o; i + 1 < pcm.length && n < N; i += 2, n++) { const v = pcm.readInt16LE(i); e += v * v; if (n) d += (v - pv) * (v - pv); pv = v; } rms.push(Math.sqrt(e / Math.max(1, n))); tilt.push(e > 0 ? Math.log(d / e + 1e-6) : null); }
    const pct = (a, q) => [...a].sort((x, y) => x - y)[Math.floor(a.length * q)];
    const top = pct(rms, 0.95) || 1, amp = rms.map((v) => Math.min(9, Math.round((v / top) * 9)));
    const voiced = tilt.filter((v, i) => v != null && amp[i] >= 2), lo = pct(voiced, 0.1) ?? 0, hi = pct(voiced, 0.9) ?? 1;
    lips[k] = `${amp.join('')}|${tilt.map((v, i) => (v == null || amp[i] < 2 ? 5 : Math.max(0, Math.min(9, Math.round(((v - lo) / (hi - lo || 1)) * 9))))).join('')}`;   // 크기|음색 (0 오므림 ~ 9 옆으로)
  }
  fs.writeFileSync(path.join(DIR, 'lips.json'), JSON.stringify(lips));
  const bytes = fs.readdirSync(DIR).filter((f) => f.endsWith('.mp3')).reduce((a, f) => a + fs.statSync(path.join(DIR, f)).size, 0);
  console.log(`[${lang}] 문장 ${list.length}개 · 새로 만듦 ${made} · ${VOICE} · 합계 ${(bytes / 1048576).toFixed(1)}MB`);
}
