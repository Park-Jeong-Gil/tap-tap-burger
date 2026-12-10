import type { Ingredient, DifficultyTier } from "@/types";

// ─── HP ───────────────────────────────────────────────
export const HP_MAX = 100;
export const HP_INIT = 100;

export const HP_DELTA = {
  correctSubmit: 15,
  comboSubmit: 20,
  wrongSubmit: -10,
  orderTimeout: -20,
  orderPass: -10,
} as const;

// ─── 점수 ─────────────────────────────────────────────
export const BASE_SCORE = 100;

// combo count → multiplier
export const COMBO_MULTIPLIERS: {
  min: number;
  max: number;
  multiplier: number;
}[] = [
  { min: 1, max: 2, multiplier: 1.5 },
  { min: 3, max: 5, multiplier: 2.0 },
  { min: 6, max: 9, multiplier: 3.0 },
  { min: 10, max: Infinity, multiplier: 5.0 },
];

// ─── 난이도 스케일링 (주문 순번 기반) ────────────────
// minOrders: 해당 티어가 적용되기 시작하는 누적 주문 인덱스
export const DIFFICULTY_TIERS: { minOrders: number; tier: DifficultyTier }[] = [
  {
    minOrders: 0,
    tier: { minIngredients: 3, timerMultiplier: 1.6, hpDrainPerSec: 0.3, minSecondsPerIngredient: 1 },
    // tier: { minIngredients: 10, timerMultiplier: 20, hpDrainPerSec: 0.4 },
  }, // 시작
  {
    minOrders: 5,
    tier: { minIngredients: 4, timerMultiplier: 1.5, hpDrainPerSec: 0.8, minSecondsPerIngredient: 1 },
    // tier: { minIngredients: 4, timerMultiplier: 10, hpDrainPerSec: 0.8 },
  }, // 적응
  {
    minOrders: 10,
    tier: { minIngredients: 5, timerMultiplier: 1.2, hpDrainPerSec: 2.0, minSecondsPerIngredient: 1 },
    // tier: { minIngredients: 5, timerMultiplier: 10, hpDrainPerSec: 1.2 },
  }, // 적응
  {
    minOrders: 15,
    tier: { minIngredients: 6, timerMultiplier: 1, hpDrainPerSec: 3.2, minSecondsPerIngredient: 1 },
    // tier: { minIngredients: 6, timerMultiplier: 10, hpDrainPerSec: 1.6 },
  }, // 가속
  {
    minOrders: 20,
    tier: { minIngredients: 7, timerMultiplier: 0.8, hpDrainPerSec: 4.5, minSecondsPerIngredient: 0.8 },
    // tier: { minIngredients: 7, timerMultiplier: 10, hpDrainPerSec: 2.2 },
  }, // 압박
  {
    minOrders: 25,
    tier: { minIngredients: 8, timerMultiplier: 0.68, hpDrainPerSec: 6.0, minSecondsPerIngredient: 0.7 },
  }, // 위기
  {
    minOrders: 30,
    tier: { minIngredients: 9, timerMultiplier: 0.4, hpDrainPerSec: 8.2, minSecondsPerIngredient: 0.6 },
  }, // 극한
  {
    minOrders: 35,
    tier: { minIngredients: 11, timerMultiplier: 0.12, hpDrainPerSec: 10.0, minSecondsPerIngredient: 0.6 },
  }, // 광기
  {
    minOrders: 40,
    tier: { minIngredients: 12, timerMultiplier: 0.08, hpDrainPerSec: 12.0, minSecondsPerIngredient: 0.6 },
  }, // 지옥
];

// ─── 대전 모드 난이도: 경과 시간 기반 ─────────────────
// 대전에서 주문 순번 기반 난이도를 쓰면 빨리 클리어할수록 HP 감소가 빨라져
// 아무것도 안 하는 쪽이 유리해지는 역전 현상이 생김 → 두 사람이 같은 시간표로 어려워지도록 시간 기준 사용.
// DIFFICULTY_TIERS[i]가 VERSUS_TIER_SECONDS[i]초부터 적용된다.
export const VERSUS_TIER_SECONDS = [0, 25, 50, 75, 100, 120, 140, 160, 180];

// ─── 재료 ─────────────────────────────────────────────
export const INGREDIENTS: Ingredient[] = [
  "patty",
  "cheese",
  "veggie",
  "sauce",
  "onion",
  "tomato",
];

// ─── 키 맵핑 ──────────────────────────────────────────
export const KEY_MAP: Record<string, Ingredient | "cancel" | "submit" | "pass"> = {
  w: "patty",
  W: "patty",
  s: "cheese",
  S: "cheese",
  a: "veggie",
  A: "veggie",
  d: "sauce",
  D: "sauce",
  q: "onion",
  Q: "onion",
  e: "tomato",
  E: "tomato",
  p: "pass",
  P: "pass",
  Escape: "cancel",
  Backspace: "cancel",
  Enter: "submit",
  " ": "submit",
};

// 한글 입력기 등으로 e.key가 'ㅈ'/'Process'처럼 들어올 때를 대비한 물리 키 위치 매핑
export const CODE_MAP: Record<string, Ingredient | "cancel" | "submit" | "pass"> = {
  KeyW: "patty",
  KeyS: "cheese",
  KeyA: "veggie",
  KeyD: "sauce",
  KeyQ: "onion",
  KeyE: "tomato",
  KeyP: "pass",
  Enter: "submit",
  NumpadEnter: "submit",
  Space: "submit",
  Escape: "cancel",
  Backspace: "cancel",
};

// 키 입력 → 게임 동작. 글자(e.key) 기준을 우선하고(키보드 배열이 다른 사용자도 화면 안내와 일치),
// 매핑이 없으면 물리 키 위치(e.code)로 판별 — 한/영 키가 한글 상태여도 동작
export function resolveKeyAction(e: Pick<KeyboardEvent, "key" | "code">) {
  return KEY_MAP[e.key] ?? CODE_MAP[e.code];
}

// 코업: 모든 가능한 키 (랜덤 배분용)
export const ALL_COOP_ACTIONS = [
  "patty",
  "cheese",
  "veggie",
  "sauce",
  "onion",
  "tomato",
  "cancel",
  "submit",
] as const;

// ─── 타이머 ───────────────────────────────────────────
export const BASE_SECONDS_PER_INGREDIENT = 1.0; // 재료 1개당 기본 초
export const MULTI_MAX_INGREDIENTS = 6; // 멀티 모드 재료 최대 개수
export const ORDER_REFRESH_DELAY_MS = 800;
export const FEVER_SECONDS = 6;
export const FEVER_INTERVAL_CLEARS = 5;
export const FEVER_SCORE_PER_STACK = 50;
export const FEVER_TIMEOUT_GRACE_SECONDS = 0.3;

// ─── localStorage 키 ──────────────────────────────────
export const SESSION_STORAGE_KEY = "ttb_session_id";
export const NICKNAME_STORAGE_KEY = "ttb_nickname";
export const ACTIVE_ROOM_STORAGE_KEY = "ttb_active_room";
// 다시 하기로 내가 만든 방 (DB에 host_player_id가 없는 경우의 방장 판별용)
export const HOSTED_ROOM_SESSION_KEY = "ttb_hosted_room";
