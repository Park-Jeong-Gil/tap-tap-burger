'use client';

import { create } from 'zustand';
import type { Ingredient, Order, GameStatus, GameMode, DifficultyTier } from '@/types';
import {
  HP_MAX,
  HP_INIT,
  HP_DELTA,
  BASE_SECONDS_PER_INGREDIENT,
  INGREDIENTS,
  MULTI_MAX_INGREDIENTS,
  ORDER_REFRESH_DELAY_MS,
  FEVER_INTERVAL_CLEARS,
  FEVER_SCORE_PER_STACK,
  FEVER_TIMEOUT_GRACE_SECONDS,
} from '@/lib/constants';
import {
  generateOrder,
  generateFeverOrder,
  validateBurger,
  isCombo,
  getClearJudgement,
  calcScore,
  getDifficulty,
  getDifficultyByTime,
} from '@/lib/gameLogic';
import { upsertScore } from '@/lib/supabase';

const INITIAL_ORDER_COUNT = 3;

// 대전은 경과 시간 기반, 그 외는 주문 순번 기반 난이도
function tierFor(mode: GameMode, orderCounter: number, playTime: number): DifficultyTier {
  return mode === 'versus' ? getDifficultyByTime(playTime) : getDifficulty(orderCounter);
}
const MAX_ATTACK_COUNT = 6;

export interface GameState {
  status: GameStatus;
  hp: number;
  score: number;
  combo: number;
  maxCombo: number;
  orders: Order[];
  currentBurger: Ingredient[];
  lastSubmittedBurger: Ingredient[];
  orderCounter: number;
  submitFlash: 'correct' | 'wrong' | null;
  lastScoreGain: number;
  lastComboOnSubmit: number;
  lastClearJudgement: 'perfect' | 'good' | 'clear' | null;
  wrongFlashCount: number;
  timeoutFlashCount: number;
  clearedCount: number;
  attackReceivedFlashCount: number;
  attackReceivedCount: number;
  attackReceivedType: 'combo' | 'fever_delta';
  inputLockedAt: number;
  mode: GameMode;

  // fever state
  isFeverActive: boolean;
  feverIngredient: Ingredient | null;
  feverEndAt: number;
  feverStackCount: number;
  pendingFeverOrder: boolean;
  nextFeverClearTarget: number;
  feverCycleCounter: number;
  lastFeverResultCount: number;
  lastFeverResultCycle: number;
  feverResultSeq: number;
  lastWasFeverClear: boolean;

  // 제출 이벤트 카운터 (협동 모드 스냅샷 동기화 시 제출 연출을 1회만 재생하기 위함)
  submitSeq: number;
  // 게임 진행 시간(초) — 대전 난이도 계산용
  playTime: number;
  // 게임 시작 전(카운트다운 중) 도착한 공격 — startGame 시 적용
  queuedAttacks: { count: number; attackType: 'combo' | 'fever_delta' }[];

  // actions
  startGame: (mode?: GameMode) => void;
  resetGame: () => void;
  addIngredient: (ingredient: Ingredient) => void;
  removeLastIngredient: () => void;
  clearBurger: () => void;
  submitBurger: () => void;
  passOrder: () => void;
  tick: (delta: number) => void;
  saveScore: (playerId: string) => Promise<SaveScoreResult>;
  addOrdersFromAttack: (count: number, attackType?: 'combo' | 'fever_delta') => void;
  forceGameOver: () => void;
  pauseGame: () => void;
  resumeGame: () => void;
  clearFlash: () => void;
}

export interface SaveScoreResult {
  saved: boolean;
  isNewRecord: boolean;
  reason: 'saved' | 'skipped_zero' | 'skipped_coop_team_mode' | 'error';
  errorMessage?: string;
}

function createInitialOrders(
  count: number,
  maxIngredients?: number,
  tier?: DifficultyTier,
): { orders: Order[]; counter: number } {
  const orders: Order[] = [];
  for (let i = 0; i < count; i++) {
    orders.push(generateOrder(i, undefined, maxIngredients, undefined, tier));
  }
  return { orders, counter: count };
}

function getActiveFeverState(orders: Order[], currentBurger: Ingredient[]) {
  const active = orders[0];
  if (!active || active.type !== 'fever') {
    return {
      isFeverActive: false,
      feverIngredient: null,
      feverEndAt: 0,
      feverStackCount: 0,
    };
  }
  return {
    isFeverActive: true,
    feverIngredient: active.feverIngredient ?? active.ingredients[0] ?? null,
    feverEndAt: Date.now() + Math.max(0, active.timeLimit - active.elapsed) * 1000,
    feverStackCount: currentBurger.length,
  };
}

function makeNextOrder(params: {
  orderCounter: number;
  pendingFeverOrder: boolean;
  feverCycleCounter: number;
  maxIngredients?: number;
  tier?: DifficultyTier;
}) {
  const { orderCounter, pendingFeverOrder, feverCycleCounter, maxIngredients, tier } = params;
  if (pendingFeverOrder) {
    return {
      order: generateFeverOrder(orderCounter, feverCycleCounter + 1),
      nextOrderCounter: orderCounter + 1,
      nextPendingFeverOrder: false,
      nextFeverCycleCounter: feverCycleCounter + 1,
    };
  }

  return {
    order: generateOrder(orderCounter, undefined, maxIngredients, undefined, tier),
    nextOrderCounter: orderCounter + 1,
    nextPendingFeverOrder: false,
    nextFeverCycleCounter: feverCycleCounter,
  };
}

export const useGameStore = create<GameState>((set, get) => ({
  status: 'idle',
  hp: HP_INIT,
  score: 0,
  combo: 0,
  maxCombo: 0,
  orders: [],
  currentBurger: [],
  lastSubmittedBurger: [],
  orderCounter: 0,
  submitFlash: null,
  lastScoreGain: 0,
  lastComboOnSubmit: 0,
  lastClearJudgement: null,
  wrongFlashCount: 0,
  timeoutFlashCount: 0,
  clearedCount: 0,
  attackReceivedFlashCount: 0,
  attackReceivedCount: 0,
  attackReceivedType: 'combo',
  inputLockedAt: 0,
  mode: 'single',
  isFeverActive: false,
  feverIngredient: null,
  feverEndAt: 0,
  feverStackCount: 0,
  pendingFeverOrder: false,
  nextFeverClearTarget: FEVER_INTERVAL_CLEARS,
  feverCycleCounter: 0,
  lastFeverResultCount: 0,
  lastFeverResultCycle: 0,
  feverResultSeq: 0,
  lastWasFeverClear: false,
  submitSeq: 0,
  queuedAttacks: [],
  playTime: 0,

  startGame: (mode = 'single') => {
    const queued = mode === 'versus' ? get().queuedAttacks : [];
    const maxIng = mode !== 'single' ? MULTI_MAX_INGREDIENTS : undefined;
    const { orders, counter } = createInitialOrders(
      INITIAL_ORDER_COUNT,
      maxIng,
      mode === 'versus' ? getDifficultyByTime(0) : undefined,
    );
    set({
      status: 'playing',
      hp: HP_INIT,
      score: 0,
      combo: 0,
      maxCombo: 0,
      orders,
      currentBurger: [],
      lastSubmittedBurger: [],
      orderCounter: counter,
      submitFlash: null,
      lastScoreGain: 0,
      lastComboOnSubmit: 0,
      lastClearJudgement: null,
      wrongFlashCount: 0,
      timeoutFlashCount: 0,
      clearedCount: 0,
      attackReceivedFlashCount: 0,
      attackReceivedCount: 0,
      attackReceivedType: 'combo',
      inputLockedAt: 0,
      mode,
      isFeverActive: false,
      feverIngredient: null,
      feverEndAt: 0,
      feverStackCount: 0,
      pendingFeverOrder: false,
      nextFeverClearTarget: FEVER_INTERVAL_CLEARS,
      feverCycleCounter: 0,
      lastFeverResultCount: 0,
      lastFeverResultCycle: 0,
      feverResultSeq: 0,
      lastWasFeverClear: false,
      submitSeq: 0,
      queuedAttacks: [],
      playTime: 0,
    });
    for (const attack of queued) {
      get().addOrdersFromAttack(attack.count, attack.attackType);
    }
  },

  resetGame: () => {
    set({
      status: 'idle',
      hp: HP_INIT,
      score: 0,
      combo: 0,
      maxCombo: 0,
      orders: [],
      currentBurger: [],
      lastSubmittedBurger: [],
      orderCounter: 0,
      submitFlash: null,
      lastScoreGain: 0,
      lastComboOnSubmit: 0,
      lastClearJudgement: null,
      wrongFlashCount: 0,
      timeoutFlashCount: 0,
      clearedCount: 0,
      attackReceivedFlashCount: 0,
      attackReceivedCount: 0,
      attackReceivedType: 'combo',
      inputLockedAt: 0,
      isFeverActive: false,
      feverIngredient: null,
      feverEndAt: 0,
      feverStackCount: 0,
      pendingFeverOrder: false,
      nextFeverClearTarget: FEVER_INTERVAL_CLEARS,
      feverCycleCounter: 0,
      lastFeverResultCount: 0,
      lastFeverResultCycle: 0,
      feverResultSeq: 0,
      lastWasFeverClear: false,
      submitSeq: 0,
      queuedAttacks: [],
      playTime: 0,
    });
  },

  addIngredient: (ingredient) => {
    const { status, currentBurger, inputLockedAt, isFeverActive, feverIngredient } = get();
    if (status !== 'playing') return;
    if (inputLockedAt > 0 && Date.now() - inputLockedAt < ORDER_REFRESH_DELAY_MS) return;
    if (isFeverActive && feverIngredient && ingredient !== feverIngredient) return;

    const nextBurger = [...currentBurger, ingredient];
    set({
      currentBurger: nextBurger,
      ...(isFeverActive ? { feverStackCount: nextBurger.length } : {}),
    });
  },

  removeLastIngredient: () => {
    const { status, currentBurger, isFeverActive } = get();
    if (status !== 'playing' || currentBurger.length === 0) return;
    if (isFeverActive) return;
    set({ currentBurger: currentBurger.slice(0, -1) });
  },

  clearBurger: () => {
    const { status, currentBurger, isFeverActive } = get();
    if (status !== 'playing' || currentBurger.length === 0) return;
    if (isFeverActive) return;
    set({ currentBurger: [] });
  },

  submitBurger: () => {
    const {
      status,
      orders,
      currentBurger,
      combo,
      maxCombo,
      score,
      hp,
      inputLockedAt,
      orderCounter,
      mode,
      clearedCount,
      pendingFeverOrder,
      nextFeverClearTarget,
      feverCycleCounter,
      feverResultSeq,
    } = get();

    if (status !== 'playing' || orders.length === 0 || currentBurger.length === 0) return;
    if (inputLockedAt > 0 && Date.now() - inputLockedAt < ORDER_REFRESH_DELAY_MS) return;

    const targetOrder = orders[0];
    const maxIng = mode !== 'single' ? MULTI_MAX_INGREDIENTS : undefined;

    if (targetOrder.type === 'fever') {
      const feverStack = currentBurger.length;
      const points = feverStack * FEVER_SCORE_PER_STACK;
      const newHp = Math.min(HP_MAX, hp + feverStack);
      const remaining = orders.slice(1);
      const next = makeNextOrder({
        orderCounter,
        pendingFeverOrder,
        feverCycleCounter,
        maxIngredients: maxIng,
        tier: tierFor(mode, orderCounter, get().playTime),
      });
      const newOrders = [...remaining, next.order];
      const feverState = getActiveFeverState(newOrders, []);
      const feverCycle = targetOrder.feverCycle ?? feverCycleCounter;

      set({
        hp: newHp,
        score: score + points,
        orders: newOrders,
        currentBurger: [],
        lastSubmittedBurger: [...currentBurger],
        orderCounter: next.nextOrderCounter,
        clearedCount: clearedCount + 1,
        submitFlash: 'correct',
        submitSeq: get().submitSeq + 1,
        lastScoreGain: points,
        lastComboOnSubmit: 0,
        lastClearJudgement: 'perfect',
        lastWasFeverClear: true,
        inputLockedAt: Date.now(),
        pendingFeverOrder: next.nextPendingFeverOrder,
        // 피버 클리어는 다음 피버까지의 횟수에 포함하지 않음 → 정확히 일반 주문 5번 성공마다 피버
        nextFeverClearTarget: nextFeverClearTarget + 1,
        feverCycleCounter: next.nextFeverCycleCounter,
        lastFeverResultCount: feverStack,
        lastFeverResultCycle: feverCycle,
        feverResultSeq: feverResultSeq + 1,
        ...feverState,
      });
      return;
    }

    const isValid = validateBurger(currentBurger, targetOrder.ingredients);
    if (!isValid) {
      const newHp = Math.max(0, hp + HP_DELTA.wrongSubmit);
      set({
        hp: newHp,
        currentBurger: [],
        combo: 0,
        submitFlash: 'wrong',
        submitSeq: get().submitSeq + 1,
        status: newHp <= 0 ? 'gameover' : 'playing',
        wrongFlashCount: get().wrongFlashCount + 1,
        lastScoreGain: 0,
        lastComboOnSubmit: 0,
        lastClearJudgement: null,
      });
      return;
    }

    const wasCombo = isCombo(targetOrder.elapsed, targetOrder.timeLimit);
    const clearJudgement = getClearJudgement(targetOrder.elapsed, targetOrder.timeLimit);
    const newCombo = wasCombo ? combo + 1 : 0;
    const points = calcScore(newCombo);
    const newScore = score + points;
    const newMaxCombo = Math.max(maxCombo, newCombo);
    const hpDelta = wasCombo ? HP_DELTA.comboSubmit : HP_DELTA.correctSubmit;
    const newHp = Math.min(HP_MAX, hp + hpDelta);
    const newClearedCount = clearedCount + 1;

    let nextPendingFeverOrder = pendingFeverOrder;
    let nextFeverTarget = nextFeverClearTarget;
    if (newClearedCount >= nextFeverTarget) {
      nextPendingFeverOrder = true;
      nextFeverTarget += FEVER_INTERVAL_CLEARS;
    }

    const remaining = orders.slice(1);
    const next = makeNextOrder({
      orderCounter,
      pendingFeverOrder: nextPendingFeverOrder,
      feverCycleCounter,
      maxIngredients: maxIng,
      tier: tierFor(mode, orderCounter, get().playTime),
    });
    // 피버는 5번째 성공 직후 바로 시작 (대기열 뒤에 붙이면 2주문 늦게 시작돼 "5번마다" 규칙과 어긋남)
    const newOrders =
      next.order.type === 'fever' ? [next.order, ...remaining] : [...remaining, next.order];
    const feverState = getActiveFeverState(newOrders, []);

    set({
      hp: newHp,
      score: newScore,
      combo: newCombo,
      maxCombo: newMaxCombo,
      orders: newOrders,
      currentBurger: [],
      lastSubmittedBurger: [...currentBurger],
      orderCounter: next.nextOrderCounter,
      clearedCount: newClearedCount,
      submitFlash: 'correct',
      submitSeq: get().submitSeq + 1,
      lastScoreGain: points,
      lastComboOnSubmit: wasCombo ? newCombo : 0,
      lastClearJudgement: clearJudgement,
      lastWasFeverClear: false,
      inputLockedAt: Date.now(),
      pendingFeverOrder: next.nextPendingFeverOrder,
      nextFeverClearTarget: nextFeverTarget,
      feverCycleCounter: next.nextFeverCycleCounter,
      ...feverState,
    });
  },

  passOrder: () => {
    const {
      status,
      orders,
      hp,
      orderCounter,
      mode,
      pendingFeverOrder,
      feverCycleCounter,
      inputLockedAt,
    } = get();

    if (status !== 'playing' || orders.length === 0) return;
    if (inputLockedAt > 0 && Date.now() - inputLockedAt < ORDER_REFRESH_DELAY_MS) return;

    const active = orders[0];
    if (active.type === 'fever') return;

    const newHp = Math.max(0, hp + HP_DELTA.orderPass);
    const remaining = orders.slice(1);
    const maxIng = mode !== 'single' ? MULTI_MAX_INGREDIENTS : undefined;

    const next = makeNextOrder({
      orderCounter,
      pendingFeverOrder,
      feverCycleCounter,
      maxIngredients: maxIng,
      tier: tierFor(mode, orderCounter, get().playTime),
    });

    const newOrders = [...remaining, next.order];
    const feverState = getActiveFeverState(newOrders, []);

    set({
      hp: newHp,
      orders: newOrders,
      currentBurger: [],
      combo: 0,
      orderCounter: next.nextOrderCounter,
      pendingFeverOrder: next.nextPendingFeverOrder,
      feverCycleCounter: next.nextFeverCycleCounter,
      status: newHp <= 0 ? 'gameover' : 'playing',
      inputLockedAt: Date.now(),
      ...feverState,
    });
  },

  tick: (delta: number) => {
    const {
      status,
      orders,
      hp,
      timeoutFlashCount,
      mode,
      orderCounter: startCounter,
      pendingFeverOrder: startPendingFever,
      feverCycleCounter: startFeverCycle,
      currentBurger,
      feverResultSeq,
      inputLockedAt,
    } = get();

    if (status !== 'playing' || orders.length === 0) return;

    let orderCounter = startCounter;
    let pendingFeverOrder = startPendingFever;
    let feverCycleCounter = startFeverCycle;

    const newPlayTime = get().playTime + delta;
    const diff = tierFor(mode, orderCounter, newPlayTime);
    let newHp = hp - diff.hpDrainPerSec * delta;

    const active = orders[0];
    const isOrderRefreshDelay =
      inputLockedAt > 0 && Date.now() - inputLockedAt < ORDER_REFRESH_DELAY_MS;
    const elapsedDelta = isOrderRefreshDelay ? 0 : delta;
    const newElapsed = active.elapsed + elapsedDelta;
    const timeoutLimit =
      active.type === 'fever'
        ? active.timeLimit + FEVER_TIMEOUT_GRACE_SECONDS
        : active.timeLimit;
    const timedOut = newElapsed > timeoutLimit;

    let queueOrders: Order[];
    if (timedOut) {
      queueOrders = orders.slice(1);
      if (active.type === 'normal') {
        newHp += HP_DELTA.orderTimeout;
      }
    } else {
      queueOrders = [{ ...active, elapsed: newElapsed }, ...orders.slice(1)];
    }

    newHp = Math.max(0, newHp);

    const maxIng = mode !== 'single' ? MULTI_MAX_INGREDIENTS : undefined;
    if (timedOut) {
      const next = makeNextOrder({
        orderCounter,
        pendingFeverOrder,
        feverCycleCounter,
        maxIngredients: maxIng,
        tier: tierFor(mode, orderCounter, newPlayTime),
      });
      queueOrders.push(next.order);
      orderCounter = next.nextOrderCounter;
      pendingFeverOrder = next.nextPendingFeverOrder;
      feverCycleCounter = next.nextFeverCycleCounter;
    }

    const isFeverTimeout = timedOut && active.type === 'fever';
    const nextBurger = timedOut ? [] : currentBurger;
    const feverState = getActiveFeverState(queueOrders, nextBurger);

    set({
      hp: newHp,
      playTime: newPlayTime,
      orders: queueOrders,
      orderCounter,
      pendingFeverOrder,
      feverCycleCounter,
      status: newHp <= 0 ? 'gameover' : 'playing',
      ...(timedOut
        ? active.type === 'normal'
          ? {
              combo: 0,
              currentBurger: [],
              timeoutFlashCount: timeoutFlashCount + 1,
              inputLockedAt: Date.now(),
              lastClearJudgement: null,
            }
          : {
              currentBurger: [],
              inputLockedAt: Date.now(),
            }
        : {}),
      ...(isFeverTimeout
        ? {
            lastFeverResultCount: 0,
            lastFeverResultCycle: active.feverCycle ?? feverCycleCounter,
            feverResultSeq: feverResultSeq + 1,
          }
        : {}),
      ...feverState,
    });
  },

  saveScore: async (playerId: string) => {
    const { score, maxCombo, mode } = get();
    if (mode === 'coop') {
      return {
        saved: false,
        isNewRecord: false,
        reason: 'skipped_coop_team_mode',
      };
    }

    // 0점 기록은 리더보드에 남기지 않음 (첫 판 0점에 '신기록' 표시되는 문제 포함)
    if (score <= 0) {
      return {
        saved: false,
        isNewRecord: false,
        reason: 'skipped_zero',
      };
    }

    try {
      const prev = await upsertScore(playerId, mode, score, maxCombo);
      return {
        saved: true,
        isNewRecord: prev === null || score > prev,
        reason: 'saved',
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error('[saveScore] failed to save score', {
        playerId,
        mode,
        score,
        maxCombo,
        error,
      });
      return {
        saved: false,
        isNewRecord: false,
        reason: 'error',
        errorMessage,
      };
    }
  },

  addOrdersFromAttack: (rawCount: number, attackType: 'combo' | 'fever_delta' = 'combo') => {
    // 네트워크로 받은 값이므로 범위 검증 (NaN/거대값 방지)
    const count = Math.min(MAX_ATTACK_COUNT, Math.floor(Number(rawCount)));
    if (!Number.isFinite(count) || count <= 0) return;

    const { status, orders, orderCounter, queuedAttacks } = get();
    if (status !== 'playing' || orders.length === 0) {
      // 상대가 먼저 시작한 경우(카운트다운 중) — 게임 시작 시 적용
      if (status === 'idle' && queuedAttacks.length < 10) {
        set({ queuedAttacks: [...queuedAttacks, { count, attackType }] });
      }
      return;
    }

    const lastNormalIdx = [...orders].reverse().findIndex((o) => o.type === 'normal');
    if (lastNormalIdx < 0) return;
    const idx = orders.length - 1 - lastNormalIdx;
    const target = orders[idx];

    const extra: Ingredient[] = Array.from({ length: count }, () =>
      INGREDIENTS[Math.floor(Math.random() * INGREDIENTS.length)],
    );
    // 공격으로 추가된 재료에도 일반 주문과 같은 재료당 최소 시간 적용
    const attackTier = tierFor(get().mode, orderCounter, get().playTime);
    const extraTime =
      count *
      Math.max(BASE_SECONDS_PER_INGREDIENT * attackTier.timerMultiplier, attackTier.minSecondsPerIngredient);

    const newOrders = [...orders];
    newOrders[idx] = {
      ...target,
      ingredients: [...target.ingredients, ...extra],
      timeLimit: target.timeLimit + extraTime,
    };

    set({
      orders: newOrders,
      attackReceivedFlashCount: get().attackReceivedFlashCount + 1,
      attackReceivedCount: count,
      attackReceivedType: attackType,
    });
  },

  // 일시정지: status가 playing이 아니면 tick/입력이 모두 멈춤 (싱글 전용)
  pauseGame: () => {
    if (get().status === 'playing') set({ status: 'paused' });
  },

  resumeGame: () => {
    if (get().status === 'paused') set({ status: 'playing' });
  },

  forceGameOver: () => {
    if (get().status === 'playing') set({ status: 'gameover' });
  },

  clearFlash: () => set({
    submitFlash: null,
    lastSubmittedBurger: [],
    lastScoreGain: 0,
    lastComboOnSubmit: 0,
    lastClearJudgement: null,
    lastWasFeverClear: false,
  }),
}));
