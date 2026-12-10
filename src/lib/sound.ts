'use client';

import type { Ingredient } from '@/types';

// ─── 효과음 + 배경음 (8비트 칩튠, Web Audio로 직접 합성) ──────────────
// 음원 파일 없이 펄스파/삼각파/노이즈로 소리를 만든다.
// 브라우저 자동재생 정책상 첫 터치/키 입력 때 오디오가 활성화된다.

export type SfxKind =
  | 'stack' // 재료 쌓기 (재료마다 음높이 다름)
  | 'feverStack' // 피버 중 쌓기
  | 'cancel' // 쌓은 재료 비우기
  | 'pass' // 주문 패스
  | 'clear' // 주문 완성
  | 'perfect' // 완성 (PERFECT 판정)
  | 'combo' // 콤보 완성 (콤보 수에 따라 음이 올라감)
  | 'fail' // 오답
  | 'timeout' // 시간 초과
  | 'feverStart' // 피버 시작
  | 'feverWarn' // 피버 종료 임박 (완성 알림)
  | 'feverClear' // 피버 완성
  | 'feverMiss' // 피버를 완성하지 못함
  | 'attacked' // 대전: 공격 받음
  | 'gameOver'
  | 'count' // 카운트다운 3,2,1
  | 'go' // 카운트다운 GO!
  | 'record'; // 신기록

// ─── 설정 (효과음/배경음 켜기·끄기) ─────────────────────────────
const SFX_KEY = 'ttb_sfx';
const BGM_KEY = 'ttb_bgm';
const listeners = new Set<() => void>();

export function isSfxEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  return localStorage.getItem(SFX_KEY) !== 'off';
}

export function isBgmEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  return localStorage.getItem(BGM_KEY) !== 'off';
}

export function subscribeSound(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setSfxEnabled(enabled: boolean) {
  localStorage.setItem(SFX_KEY, enabled ? 'on' : 'off');
  listeners.forEach((l) => l());
  if (enabled) sfx('clear'); // 켰을 때 바로 들려줌
}

export function setBgmEnabled(enabled: boolean) {
  localStorage.setItem(BGM_KEY, enabled ? 'on' : 'off');
  listeners.forEach((l) => l());
  if (!enabled) haltBgm();
  else if (wantedTrack) bgm.play(wantedTrack);
}

// ─── 오디오 기반 ────────────────────────────────────────────
let ctx: AudioContext | null = null;
let sfxBus: GainNode | null = null;
let bgmBus: GainNode | null = null;
let pulse25: PeriodicWave | null = null;
let pulse12: PeriodicWave | null = null;
let noiseBuf: AudioBuffer | null = null;

const MASTER_VOLUME = 0.7;
const SFX_VOLUME = 0.55;
const BGM_VOLUME = 0.32;

// 펄스파 (듀티비 d) — 패미컴 특유의 얇은 사각파 음색
function makePulse(c: AudioContext, duty: number) {
  const n = 64;
  const real = new Float32Array(n);
  const imag = new Float32Array(n);
  for (let i = 1; i < n; i++) real[i] = (2 / (i * Math.PI)) * Math.sin(i * Math.PI * duty);
  return c.createPeriodicWave(real, imag);
}

function ensureCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (ctx) return ctx;
  const AC =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  const c = new AC();
  const master = c.createGain();
  master.gain.value = MASTER_VOLUME;
  // 여러 소리가 겹쳐도 찢어지지 않게
  const comp = c.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.ratio.value = 4;
  master.connect(comp).connect(c.destination);
  sfxBus = c.createGain();
  sfxBus.gain.value = SFX_VOLUME;
  sfxBus.connect(master);
  bgmBus = c.createGain();
  bgmBus.gain.value = BGM_VOLUME;
  bgmBus.connect(master);
  pulse25 = makePulse(c, 0.25);
  pulse12 = makePulse(c, 0.125);
  noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate);
  const data = noiseBuf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  ctx = c;
  return c;
}

// 첫 터치/키 입력 때 오디오 활성화 (iOS는 사용자 동작 중에만 소리를 켤 수 있음)
if (typeof window !== 'undefined') {
  let primed = false;
  const unlock = () => {
    const c = ensureCtx();
    if (!c) return;
    if (c.state !== 'running') c.resume().catch(() => {});
    if (!primed) {
      // iOS: 사용자 동작 중 무음 버퍼를 한 번 재생해야 이후 소리가 확실히 나옴
      primed = true;
      const src = c.createBufferSource();
      src.buffer = c.createBuffer(1, 1, 22050);
      src.connect(c.destination);
      src.start(0);
    }
  };
  for (const ev of ['pointerdown', 'touchend', 'keydown', 'click']) {
    window.addEventListener(ev, unlock, { capture: true, passive: true });
  }
  // 다른 앱/탭으로 가면 소리 정지, 돌아오면 재개
  document.addEventListener('visibilitychange', () => {
    if (!ctx) return;
    if (document.visibilityState === 'hidden') ctx.suspend().catch(() => {});
    else ctx.resume().catch(() => {});
  });
}

const midi = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

type Wave = OscillatorType | 'pulse25' | 'pulse12';

interface ToneOpts {
  wave: Wave;
  freq: number;
  t: number;
  dur: number;
  vol: number;
  bus: GainNode;
  to?: number; // 끝 음높이 (글라이드)
  glide?: number; // 글라이드 시간 (기본: dur)
  vibrato?: number; // 비브라토 깊이(Hz)
}

function tone(c: AudioContext, o: ToneOpts) {
  const osc = c.createOscillator();
  if (o.wave === 'pulse25' && pulse25) osc.setPeriodicWave(pulse25);
  else if (o.wave === 'pulse12' && pulse12) osc.setPeriodicWave(pulse12);
  else osc.type = o.wave as OscillatorType;
  osc.frequency.setValueAtTime(o.freq, o.t);
  if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, o.t + (o.glide ?? o.dur));
  if (o.vibrato) {
    const lfo = c.createOscillator();
    const depth = c.createGain();
    lfo.frequency.value = 7;
    depth.gain.value = o.vibrato;
    lfo.connect(depth).connect(osc.frequency);
    lfo.start(o.t);
    lfo.stop(o.t + o.dur + 0.05);
  }
  const g = c.createGain();
  const attack = Math.min(0.006, o.dur / 4);
  g.gain.setValueAtTime(0.0001, o.t);
  g.gain.exponentialRampToValueAtTime(o.vol, o.t + attack);
  g.gain.linearRampToValueAtTime(o.vol * 0.6, o.t + o.dur * 0.75);
  g.gain.exponentialRampToValueAtTime(0.0001, o.t + o.dur);
  osc.connect(g).connect(o.bus);
  osc.start(o.t);
  osc.stop(o.t + o.dur + 0.03);
}

function noise(
  c: AudioContext,
  t: number,
  dur: number,
  vol: number,
  bus: GainNode,
  filter: BiquadFilterType = 'highpass',
  freq = 1000,
  freqTo?: number,
) {
  if (!noiseBuf) return;
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  const f = c.createBiquadFilter();
  f.type = filter;
  f.frequency.setValueAtTime(freq, t);
  if (freqTo) f.frequency.exponentialRampToValueAtTime(freqTo, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(bus);
  src.start(t, Math.random() * 0.5);
  src.stop(t + dur + 0.02);
}

function kick(c: AudioContext, t: number, vol: number, bus: GainNode) {
  tone(c, { wave: 'sine', freq: 150, to: 42, glide: 0.11, t, dur: 0.14, vol, bus });
}

// ─── 효과음 ────────────────────────────────────────────────
const STACK_NOTE: Record<Ingredient, number> = {
  patty: 67, // G4
  cheese: 72, // C5
  veggie: 74, // D5
  sauce: 76, // E5
  onion: 79, // G5
  tomato: 81, // A5
};

export function sfx(kind: SfxKind, detail?: Ingredient | number) {
  if (typeof window === 'undefined' || !isSfxEnabled()) return;
  const c = ensureCtx();
  if (!c || !sfxBus) return;
  if (c.state !== 'running') c.resume().catch(() => {});
  const bus = sfxBus;
  const t = c.currentTime + 0.005;
  const seq = (notes: number[], step: number, dur: number, vol: number, wave: Wave = 'pulse25') =>
    notes.forEach((m, i) => tone(c, { wave, freq: midi(m), t: t + i * step, dur, vol, bus }));

  switch (kind) {
    case 'stack': {
      // "뽁": 짧게 위로 튀는 음 + 아주 짧은 노이즈
      const m = STACK_NOTE[(detail as Ingredient) ?? 'patty'] ?? 72;
      tone(c, { wave: 'pulse25', freq: midi(m), to: midi(m + 7), glide: 0.04, t, dur: 0.07, vol: 0.22, bus });
      noise(c, t, 0.025, 0.06, bus, 'highpass', 4000);
      break;
    }
    case 'feverStack': {
      const m = 84 + Math.floor(Math.random() * 3) * 2;
      tone(c, { wave: 'pulse12', freq: midi(m), to: midi(m + 12), glide: 0.05, t, dur: 0.08, vol: 0.2, bus });
      break;
    }
    case 'cancel':
      tone(c, { wave: 'pulse25', freq: midi(67), to: midi(55), t, dur: 0.12, vol: 0.18, bus });
      break;
    case 'pass':
      noise(c, t, 0.22, 0.18, bus, 'bandpass', 600, 3500);
      tone(c, { wave: 'triangle', freq: midi(60), to: midi(48), t, dur: 0.2, vol: 0.2, bus });
      break;
    case 'clear':
      // "띠링!"
      seq([84, 91], 0.07, 0.16, 0.2);
      break;
    case 'perfect':
      seq([84, 88, 91, 96], 0.05, 0.14, 0.2);
      tone(c, { wave: 'sine', freq: midi(103), t: t + 0.2, dur: 0.25, vol: 0.08, bus });
      break;
    case 'combo': {
      // 콤보가 쌓일수록 한 음씩 높아짐 (최대 1옥타브)
      const n = Math.min(12, Math.max(1, (detail as number) ?? 1));
      const base = 79 + n;
      seq([base, base + 4, base + 7, base + 12], 0.045, 0.12, 0.2);
      break;
    }
    case 'fail':
      // "뿌우": 낮게 떨어지는 두 음
      tone(c, { wave: 'pulse25', freq: midi(57), to: midi(54), t, dur: 0.14, vol: 0.22, bus });
      tone(c, { wave: 'pulse25', freq: midi(50), to: midi(43), t: t + 0.13, dur: 0.3, vol: 0.22, bus, vibrato: 4 });
      break;
    case 'timeout':
      // "삐삑"
      seq([93, 93], 0.11, 0.07, 0.17, 'triangle');
      tone(c, { wave: 'pulse25', freq: midi(52), to: midi(45), t: t + 0.22, dur: 0.22, vol: 0.18, bus });
      break;
    case 'feverStart':
      // 팡파레
      noise(c, t, 0.4, 0.15, bus, 'highpass', 3000);
      seq([72, 76, 79, 84], 0.065, 0.1, 0.2);
      tone(c, { wave: 'pulse25', freq: midi(88), t: t + 0.27, dur: 0.45, vol: 0.2, bus, vibrato: 6 });
      tone(c, { wave: 'pulse12', freq: midi(84), t: t + 0.27, dur: 0.45, vol: 0.12, bus });
      break;
    case 'feverWarn':
      // 빨라지는 알림 "삐-삐-삐"
      seq([96, 96, 98], 0.09, 0.06, 0.16, 'square');
      break;
    case 'feverClear':
      seq([84, 88, 91, 96, 100], 0.05, 0.12, 0.2);
      tone(c, { wave: 'pulse25', freq: midi(103), t: t + 0.26, dur: 0.4, vol: 0.18, bus, vibrato: 8 });
      noise(c, t + 0.25, 0.35, 0.1, bus, 'highpass', 6000);
      break;
    case 'feverMiss':
      seq([76, 72, 67], 0.09, 0.12, 0.18);
      break;
    case 'attacked':
      noise(c, t, 0.25, 0.22, bus, 'lowpass', 1200, 200);
      tone(c, { wave: 'square', freq: midi(45), to: midi(38), t, dur: 0.25, vol: 0.14, bus, vibrato: 10 });
      break;
    case 'gameOver':
      seq([79, 76, 72], 0.16, 0.16, 0.2);
      tone(c, { wave: 'pulse25', freq: midi(67), to: midi(60), glide: 0.6, t: t + 0.48, dur: 0.7, vol: 0.2, bus, vibrato: 5 });
      tone(c, { wave: 'triangle', freq: midi(43), t: t + 0.48, dur: 0.7, vol: 0.25, bus });
      break;
    case 'count':
      tone(c, { wave: 'pulse25', freq: midi(81), t, dur: 0.1, vol: 0.18, bus });
      break;
    case 'go':
      tone(c, { wave: 'pulse25', freq: midi(93), t, dur: 0.32, vol: 0.2, bus });
      tone(c, { wave: 'pulse12', freq: midi(88), t, dur: 0.32, vol: 0.1, bus });
      break;
    case 'record':
      seq([72, 76, 79, 84, 79, 84, 88], 0.08, 0.14, 0.18);
      tone(c, { wave: 'pulse25', freq: midi(91), t: t + 0.56, dur: 0.6, vol: 0.2, bus, vibrato: 6 });
      break;
  }
}

// ─── 배경음 (오리지널 칩튠) ───────────────────────────────────
// 16분음표 단위 스텝 시퀀서. 약간 앞서서(look-ahead) 예약해 끊김 없이 재생.

type TrackName = 'main' | 'fever';

interface Track {
  bpm: number;
  steps: number;
  schedule: (c: AudioContext, bus: GainNode, step: number, t: number, sd: number) => void;
}

const R = null; // 쉼표
const H = '-'; // 앞 음 늘이기
type Cell = number | null | '-';

// 메인 테마 "Tap Tap Burger Shop" — C장조, 8마디 (C Am F G | C Am F-G C)
const MAIN_MELODY: Cell[][] = [
  [76, 79, 84, 79, 81, 79, 76, R],
  [72, 76, 81, 76, 79, 76, 74, R],
  [77, 81, 84, 81, 86, 84, 81, R],
  [79, H, 83, 86, 83, 79, 74, R],
  [76, 79, 84, 88, 86, 84, 79, 76],
  [81, H, 84, 81, 76, H, 79, R],
  [77, 81, 84, 89, 86, 83, 79, 83],
  [84, H, 79, 76, 72, H, H, R],
];
// 마디별 [전반 코드, 후반 코드]: [베이스 루트, 화음 2음]
type Chord = { root: number; tones: [number, number] };
const C_: Chord = { root: 48, tones: [64, 67] };
const Am: Chord = { root: 45, tones: [64, 69] };
const F_: Chord = { root: 41, tones: [65, 69] };
const G_: Chord = { root: 43, tones: [62, 67] };
const MAIN_CHORDS: [Chord, Chord][] = [
  [C_, C_],
  [Am, Am],
  [F_, F_],
  [G_, G_],
  [C_, C_],
  [Am, Am],
  [F_, G_],
  [C_, C_],
];

function cellLength(row: Cell[], idx: number) {
  let len = 1;
  while (row[idx + len] === H) len++;
  return len;
}

const MAIN: Track = {
  bpm: 132,
  steps: 128,
  schedule(c, bus, step, t, sd) {
    const bar = Math.floor(step / 16);
    const s = step % 16;
    const chord = MAIN_CHORDS[bar][s < 8 ? 0 : 1];

    // 멜로디 (8분음표)
    if (s % 2 === 0) {
      const row = MAIN_MELODY[bar];
      const cell = row[s / 2];
      if (typeof cell === 'number') {
        const len = cellLength(row, s / 2) * 2;
        tone(c, { wave: 'pulse25', freq: midi(cell), t, dur: len * sd * 0.92, vol: 0.16, bus, vibrato: len >= 4 ? 3 : 0 });
      }
    }
    // 베이스: 루트-옥타브 통통 튀기
    if (s % 2 === 0) {
      const m = (s / 2) % 2 === 0 ? chord.root : chord.root + 12;
      tone(c, { wave: 'triangle', freq: midi(m), t, dur: sd * 1.7, vol: 0.3, bus });
    }
    // 화음 짧게 끊어 치기 (뒷박)
    if (s === 4 || s === 12) {
      for (const m of chord.tones) tone(c, { wave: 'pulse12', freq: midi(m), t, dur: sd * 1.4, vol: 0.05, bus });
    }
    // 드럼
    if (s === 0 || s === 8) kick(c, t, 0.35, bus);
    if (s === 4 || s === 12) noise(c, t, 0.11, 0.16, bus, 'highpass', 1800);
    if (s % 4 === 2) noise(c, t, 0.03, 0.07, bus, 'highpass', 7000);
  },
};

// 피버 테마 — 빠른 16분 아르페지오 (C F G C→G)
const FEVER_CHORDS: { root: number; arp: number[] }[] = [
  { root: 48, arp: [72, 76, 79, 84] },
  { root: 41, arp: [72, 77, 81, 84] },
  { root: 43, arp: [71, 74, 79, 83] },
  { root: 48, arp: [72, 76, 79, 84] },
];
const ARP_ORDER = [0, 1, 2, 3, 2, 1, 2, 3, 0, 1, 2, 3, 2, 3, 2, 1];

const FEVER: Track = {
  bpm: 164,
  steps: 64,
  schedule(c, bus, step, t, sd) {
    const bar = Math.floor(step / 16);
    const s = step % 16;
    // 마지막 마디 후반은 G로 돌아가며 긴장감
    const chord = bar === 3 && s >= 8 ? FEVER_CHORDS[2] : FEVER_CHORDS[bar];
    const arp = chord.arp[ARP_ORDER[s]] + (s >= 8 && bar % 2 === 1 ? 12 : 0);
    tone(c, { wave: 'pulse25', freq: midi(arp), t, dur: sd * 0.8, vol: 0.11, bus });
    if (s % 2 === 0) {
      const m = (s / 2) % 2 === 0 ? chord.root : chord.root + 12;
      tone(c, { wave: 'triangle', freq: midi(m), t, dur: sd * 1.6, vol: 0.32, bus });
    }
    // 리드 포인트 (마디 첫 박에 길게)
    if (s === 0) tone(c, { wave: 'pulse12', freq: midi(chord.arp[3] + 12), t, dur: sd * 6, vol: 0.07, bus, vibrato: 5 });
    if (s % 4 === 0) kick(c, t, 0.38, bus);
    if (s === 4 || s === 12) noise(c, t, 0.12, 0.18, bus, 'highpass', 1800);
    if (s % 2 === 1) noise(c, t, 0.025, 0.06, bus, 'highpass', 8000);
  },
};

const TRACKS: Record<TrackName, Track> = { main: MAIN, fever: FEVER };

let currentTrack: Track | null = null;
let wantedTrack: TrackName | null = null;
let seqTimer: ReturnType<typeof setInterval> | null = null;
let seqStep = 0;
let nextTime = 0;
let tempoScale = 1;

function seqTick() {
  const c = ctx;
  if (!c || !currentTrack || !bgmBus) return;
  if (c.state !== 'running') {
    nextTime = c.currentTime + 0.05;
    return;
  }
  // 오래 멈췄다 돌아온 경우 밀린 음을 몰아서 치지 않도록
  if (nextTime < c.currentTime - 0.1) nextTime = c.currentTime + 0.05;
  const sd = 60 / (currentTrack.bpm * tempoScale) / 4;
  while (nextTime < c.currentTime + 0.15) {
    currentTrack.schedule(c, bgmBus, seqStep % currentTrack.steps, nextTime, sd);
    nextTime += sd;
    seqStep++;
  }
}

function haltBgm() {
  currentTrack = null;
  if (seqTimer) clearInterval(seqTimer);
  seqTimer = null;
}

export const bgm = {
  play(name: TrackName) {
    wantedTrack = name;
    if (typeof window === 'undefined' || !isBgmEnabled()) return;
    const c = ensureCtx();
    if (!c) return;
    const track = TRACKS[name];
    if (currentTrack === track && seqTimer) return;
    currentTrack = track;
    seqStep = 0;
    nextTime = c.currentTime + 0.08;
    if (!seqTimer) seqTimer = setInterval(seqTick, 25);
    seqTick();
  },
  stop() {
    wantedTrack = null;
    haltBgm();
  },
  // 0~1: 후반으로 갈수록 템포를 조금씩 올림 (최대 +15%)
  setIntensity(x: number) {
    tempoScale = 1 + 0.15 * Math.min(1, Math.max(0, x));
  },
  get playing(): TrackName | null {
    return currentTrack ? (currentTrack === FEVER ? 'fever' : 'main') : null;
  },
};
