'use client';

import { useEffect, useRef, useCallback, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase, getRoomInfo, joinRoom } from '@/lib/supabase';
import { useRoomStore } from '@/stores/roomStore';
import { useGameStore, type GameState } from '@/stores/gameStore';
import { INGREDIENTS, ORDER_REFRESH_DELAY_MS } from '@/lib/constants';
import type { GameStatus, Ingredient, Order } from '@/types';

// 상대(파트너) 메시지가 이 시간 이상 끊기면 연결 끊김으로 판단
export const PEER_TIMEOUT_MS = 6000;
// 대기실 유효 시간 (서버 RPC의 10분 만료와 동일)
const LOBBY_TTL_MS = 10 * 60 * 1000;

// ─── 채널 생성/해제 ───────────────────────────────────
// supabase.channel(topic)은 같은 topic의 채널이 목록에 남아 있으면 그 채널을 그대로 반환한다.
// removeChannel은 서버 leave 응답 후에야 목록에서 제거하므로, 해제 직후 같은 topic을 다시 만들면
// "나가는 중"인 채널을 돌려받고 subscribe()가 무시된다 (예: /game/multi → 게임 페이지 이동, StrictMode 재마운트).
// → 해제 중인 topic은 해제가 끝난 뒤 새로 생성한다.
const pendingRemovals = new Map<string, Promise<unknown>>();

function releaseChannel(channel: RealtimeChannel) {
  const topic = channel.topic;
  const removal: Promise<unknown> = supabase
    .removeChannel(channel)
    .catch(() => {})
    .finally(() => {
      if (pendingRemovals.get(topic) === removal) pendingRemovals.delete(topic);
    });
  pendingRemovals.set(topic, removal);
}

type ChannelOptions = Parameters<typeof supabase.channel>[1];

// 채널을 (이전 해제 완료 후) 생성하고 setup 실행. 반환값은 cleanup 함수.
function mountChannel(
  name: string,
  options: ChannelOptions,
  setup: (channel: RealtimeChannel) => void,
): () => void {
  let cancelled = false;
  let channel: RealtimeChannel | null = null;
  const pending = pendingRemovals.get(`realtime:${name}`) ?? Promise.resolve();
  pending.then(() => {
    if (cancelled) return;
    channel = supabase.channel(name, options);
    setup(channel);
  });
  return () => {
    cancelled = true;
    if (channel) releaseChannel(channel);
  };
}

// 게임 종료 후 "다시 하기" 등 방 채널로 주고받는 부가 신호
export const ROOM_SIGNAL_EVENTS = ['rematch_intent', 'rematch_invite'] as const;
export type RoomSignalEvent = (typeof ROOM_SIGNAL_EVENTS)[number];
export type RoomSignalHandler = (event: RoomSignalEvent, payload: Record<string, unknown>) => void;

function bindSignals(
  channel: RealtimeChannel,
  handlerRef: { current: RoomSignalHandler | undefined },
) {
  for (const event of ROOM_SIGNAL_EVENTS) {
    channel.on('broadcast', { event }, ({ payload }) => {
      handlerRef.current?.(event, (payload ?? {}) as Record<string, unknown>);
    });
  }
}

function isIngredient(value: unknown): value is Ingredient {
  return typeof value === 'string' && (INGREDIENTS as string[]).includes(value);
}

// ─── 코업 모드 (호스트 권한 모델) ───────────────────
// 호스트(정렬된 player_id 중 가장 작은 쪽)만 게임을 시뮬레이션한다.
// 게스트는 입력만 호스트로 보내고, 호스트가 보내는 상태 스냅샷을 그대로 렌더한다.
// → 두 화면의 주문/버거/HP/점수가 항상 동일하게 유지된다.
export type CoopRole = 'host' | 'guest';

const SNAPSHOT_THROTTLE_MS = 100;
const SNAPSHOT_HEARTBEAT_MS = 250;
const GUEST_PING_MS = 1000;

interface CoopSnapshot {
  seq: number;
  ack: number; // 호스트가 처리한 마지막 게스트 입력 seq
  status: GameStatus;
  hp: number;
  score: number;
  combo: number;
  maxCombo: number;
  orders: Order[];
  currentBurger: Ingredient[];
  clearedCount: number;
  isFeverActive: boolean;
  feverIngredient: Ingredient | null;
  feverRemainingMs: number;
  wrongFlashCount: number;
  timeoutFlashCount: number;
  feverResultSeq: number;
  lastFeverResultCount: number;
  lastFeverResultCycle: number;
  submitSeq: number;
  submitFlash: GameState['submitFlash'];
  lastSubmittedBurger: Ingredient[];
  lastScoreGain: number;
  lastComboOnSubmit: number;
  lastClearJudgement: GameState['lastClearJudgement'];
  lastWasFeverClear: boolean;
  lockId: number;
  lockRemainingMs: number;
}

// 예측 입력이 이 시간 내에 ack되지 않으면(전송 유실 등) 폐기 → 호스트 상태로 수렴
const PENDING_INPUT_TTL_MS = 1500;

interface PendingInput {
  seq: number;
  sentAt: number;
  ingredient?: Ingredient;
  reset?: boolean; // submit/pass → 버거 비움
}

function buildSnapshot(s: GameState, seq: number, ack: number): CoopSnapshot {
  const now = Date.now();
  return {
    seq,
    ack,
    status: s.status,
    hp: s.hp,
    score: s.score,
    combo: s.combo,
    maxCombo: s.maxCombo,
    orders: s.orders,
    currentBurger: s.currentBurger,
    clearedCount: s.clearedCount,
    isFeverActive: s.isFeverActive,
    feverIngredient: s.feverIngredient,
    feverRemainingMs: s.isFeverActive ? Math.max(0, s.feverEndAt - now) : 0,
    wrongFlashCount: s.wrongFlashCount,
    timeoutFlashCount: s.timeoutFlashCount,
    feverResultSeq: s.feverResultSeq,
    lastFeverResultCount: s.lastFeverResultCount,
    lastFeverResultCycle: s.lastFeverResultCycle,
    submitSeq: s.submitSeq,
    submitFlash: s.submitFlash,
    lastSubmittedBurger: s.lastSubmittedBurger,
    lastScoreGain: s.lastScoreGain,
    lastComboOnSubmit: s.lastComboOnSubmit,
    lastClearJudgement: s.lastClearJudgement,
    lastWasFeverClear: s.lastWasFeverClear,
    lockId: s.inputLockedAt,
    lockRemainingMs:
      s.inputLockedAt > 0
        ? Math.max(0, ORDER_REFRESH_DELAY_MS - (now - s.inputLockedAt))
        : 0,
  };
}

interface UseCoopRoomParams {
  roomId: string;
  playerId: string;
  role: CoopRole | null;
  guestKeys: string[];
  onPeerLost: () => void;
  onSnapshotBeforeRole?: () => void;
  onSignal?: RoomSignalHandler;
}

export function useCoopRoom({
  roomId,
  playerId,
  role,
  guestKeys,
  onPeerLost,
  onSnapshotBeforeRole,
  onSignal,
}: UseCoopRoomParams) {
  const channelRef = useRef<RealtimeChannel | null>(null);
  const roleRef = useRef(role);
  const playerIdRef = useRef(playerId);
  const guestKeysRef = useRef(guestKeys);
  const onPeerLostRef = useRef(onPeerLost);
  const onSnapshotBeforeRoleRef = useRef(onSnapshotBeforeRole);
  const onSignalRef = useRef(onSignal);
  const lastPeerAtRef = useRef(0);

  // host state
  const snapshotSeqRef = useRef(0);
  const ackRef = useRef(0);
  const requestSnapshotRef = useRef<(immediate: boolean) => void>(() => {});

  // guest state
  const inputSeqRef = useRef(0);
  const pendingRef = useRef<PendingInput[]>([]);
  const lastSnapshotSeqRef = useRef(0);
  const lastLockIdRef = useRef(0);

  useEffect(() => {
    roleRef.current = role;
    playerIdRef.current = playerId;
    guestKeysRef.current = guestKeys;
    onPeerLostRef.current = onPeerLost;
    onSnapshotBeforeRoleRef.current = onSnapshotBeforeRole;
    onSignalRef.current = onSignal;
  });

  // ── 채널: roomId 기준으로 한 번만 생성 (postgres_changes는 섞지 않음 — 실패 시 broadcast까지 끊김) ──
  useEffect(() => {
    if (!roomId) return;

    const markPeer = () => {
      lastPeerAtRef.current = Date.now();
    };

    const unmount = mountChannel(`room:${roomId}`, { config: { broadcast: { self: false } } }, (channel) => {
      // [호스트] 게스트 입력 처리
      channel.on('broadcast', { event: 'input' }, ({ payload }) => {
        if (roleRef.current !== 'host') return;
        markPeer();
        const { action, seq } = (payload ?? {}) as { action?: unknown; seq?: unknown };
        if (typeof seq !== 'number' || seq <= ackRef.current) return;
        ackRef.current = seq;

        if (typeof action === 'string') {
          const s = useGameStore.getState();
          const allowed =
            guestKeysRef.current.includes(action) ||
            action === 'pass' ||
            (s.isFeverActive && (action === 'submit' || action === s.feverIngredient));
          if (allowed) {
            if (action === 'submit') s.submitBurger();
            else if (action === 'pass') s.passOrder();
            else if (isIngredient(action)) s.addIngredient(action);
          }
        }
        // 입력이 거절되어 상태 변화가 없어도 ack는 즉시 전달
        requestSnapshotRef.current(true);
      });

      bindSignals(channel, onSignalRef);

      channel.on('broadcast', { event: 'ping' }, () => {
        if (roleRef.current === 'host') markPeer();
      });

      // [게스트] 호스트 스냅샷 적용
      channel.on('broadcast', { event: 'snapshot' }, ({ payload }) => {
        if (roleRef.current === 'host') return;
        if (roleRef.current === null) {
          // 아직 역할 계산 전 — 호스트가 이미 시작했다는 신호
          onSnapshotBeforeRoleRef.current?.();
          return;
        }
        markPeer();
        const snap = payload as CoopSnapshot;
        if (typeof snap?.seq !== 'number' || snap.seq <= lastSnapshotSeqRef.current) return;
        // 이미 종료된 게임(연결 끊김 처리 등)을 늦게 도착한 스냅샷이 되살리지 않도록
        if (useGameStore.getState().status === 'gameover') return;
        // 대기실로 돌아간 상태(다시 하기 이동 중 등)에서는 이전 판 스냅샷 무시
        if (useRoomStore.getState().roomStatus === 'waiting') return;
        lastSnapshotSeqRef.current = snap.seq;

        const now = Date.now();
        pendingRef.current = pendingRef.current.filter(
          (p) => p.seq > snap.ack && now - p.sentAt < PENDING_INPUT_TTL_MS,
        );

        // 아직 호스트가 처리하지 않은 내 입력을 스냅샷 위에 다시 적용 (입력 지연 체감 감소)
        let predicted: Ingredient[] = [];
        if (snap.status === 'playing') {
          predicted = [...snap.currentBurger];
          for (const p of pendingRef.current) {
            if (p.reset) predicted = [];
            else if (p.ingredient) predicted = [...predicted, p.ingredient];
          }
        } else {
          pendingRef.current = [];
        }

        const current = useGameStore.getState();
        const patch: Partial<GameState> = {
          mode: 'coop',
          status: snap.status,
          hp: snap.hp,
          score: snap.score,
          combo: snap.combo,
          maxCombo: snap.maxCombo,
          orders: snap.orders,
          currentBurger: predicted,
          clearedCount: snap.clearedCount,
          isFeverActive: snap.isFeverActive,
          feverIngredient: snap.feverIngredient,
          feverEndAt: snap.isFeverActive ? Date.now() + snap.feverRemainingMs : 0,
          feverStackCount: snap.isFeverActive ? predicted.length : 0,
          wrongFlashCount: snap.wrongFlashCount,
          timeoutFlashCount: snap.timeoutFlashCount,
          feverResultSeq: snap.feverResultSeq,
          lastFeverResultCount: snap.lastFeverResultCount,
          lastFeverResultCycle: snap.lastFeverResultCycle,
        };

        // 제출 연출은 새 제출 이벤트일 때만 1회 적용 (매 스냅샷마다 재생 방지)
        if (snap.submitSeq !== current.submitSeq) {
          Object.assign(patch, {
            submitSeq: snap.submitSeq,
            submitFlash: snap.submitFlash,
            lastSubmittedBurger: snap.lastSubmittedBurger,
            lastScoreGain: snap.lastScoreGain,
            lastComboOnSubmit: snap.lastComboOnSubmit,
            lastClearJudgement: snap.lastClearJudgement,
            lastWasFeverClear: snap.lastWasFeverClear,
          });
        }

        // 입력 잠금은 새 잠금 이벤트일 때만, 남은 시간 기준으로 로컬 시계에 맞춰 설정
        if (snap.lockId !== lastLockIdRef.current) {
          lastLockIdRef.current = snap.lockId;
          if (snap.lockRemainingMs > 0) {
            patch.inputLockedAt = Date.now() - (ORDER_REFRESH_DELAY_MS - snap.lockRemainingMs);
          }
        }

        useGameStore.setState(patch);
      });

      channel.subscribe();
      channelRef.current = channel;
    });

    return () => {
      channelRef.current = null;
      unmount();
    };
  }, [roomId]);

  // ── [호스트] 스냅샷 송신: 이산 변화는 즉시, 연속 변화(HP/타이머)는 100ms 스로틀, 250ms 하트비트 ──
  useEffect(() => {
    if (role !== 'host') return;

    let lastSentAt = 0;
    let trailing: ReturnType<typeof setTimeout> | null = null;
    const extraTimers: ReturnType<typeof setTimeout>[] = [];

    const send = () => {
      if (trailing) {
        clearTimeout(trailing);
        trailing = null;
      }
      const s = useGameStore.getState();
      if (s.status === 'idle') return;
      lastSentAt = Date.now();
      snapshotSeqRef.current += 1;
      channelRef.current?.send({
        type: 'broadcast',
        event: 'snapshot',
        payload: buildSnapshot(s, snapshotSeqRef.current, ackRef.current),
      });
    };

    requestSnapshotRef.current = (immediate: boolean) => {
      if (immediate) {
        send();
        return;
      }
      const since = Date.now() - lastSentAt;
      if (since >= SNAPSHOT_THROTTLE_MS) send();
      else if (!trailing) trailing = setTimeout(send, SNAPSHOT_THROTTLE_MS - since);
    };

    const unsubscribe = useGameStore.subscribe((s, prev) => {
      if (s.status === 'idle') return;
      const discrete =
        s.status !== prev.status ||
        s.currentBurger !== prev.currentBurger ||
        s.orderCounter !== prev.orderCounter ||
        s.submitSeq !== prev.submitSeq ||
        s.inputLockedAt !== prev.inputLockedAt ||
        s.orders.length !== prev.orders.length ||
        s.orders[0]?.id !== prev.orders[0]?.id;
      requestSnapshotRef.current(discrete);

      // 게임 종료 스냅샷은 유실 대비 몇 번 더 전송
      if (s.status === 'gameover' && prev.status !== 'gameover') {
        extraTimers.push(setTimeout(send, 300), setTimeout(send, 1000));
      }
    });

    const heartbeat = setInterval(() => {
      const s = useGameStore.getState();
      if (s.status === 'playing' && Date.now() - lastSentAt >= SNAPSHOT_HEARTBEAT_MS) send();
    }, SNAPSHOT_HEARTBEAT_MS);

    return () => {
      unsubscribe();
      clearInterval(heartbeat);
      if (trailing) clearTimeout(trailing);
      extraTimers.forEach(clearTimeout);
      requestSnapshotRef.current = () => {};
    };
  }, [role]);

  // ── [게스트] 생존 신호 ──
  useEffect(() => {
    if (role !== 'guest') return;
    const ping = setInterval(() => {
      channelRef.current?.send({
        type: 'broadcast',
        event: 'ping',
        payload: { playerId: playerIdRef.current },
      });
    }, GUEST_PING_MS);
    return () => clearInterval(ping);
  }, [role]);

  // ── 연결 끊김 감지 (게임 진행 중 파트너 메시지가 PEER_TIMEOUT_MS 이상 없으면) ──
  useEffect(() => {
    if (!role) return;
    let playingSince = 0;
    const watchdog = setInterval(() => {
      const s = useGameStore.getState();
      if (s.status !== 'playing') {
        playingSince = 0;
        return;
      }
      if (playingSince === 0) playingSince = Date.now();
      const lastHeard = Math.max(lastPeerAtRef.current, playingSince);
      if (Date.now() - lastHeard > PEER_TIMEOUT_MS) {
        onPeerLostRef.current();
      }
    }, 1000);
    return () => clearInterval(watchdog);
  }, [role]);

  // 로컬 입력 처리: 호스트는 바로 시뮬레이션, 게스트는 호스트로 전송 + 재료 즉시 표시(예측)
  const dispatch = useCallback((action: string) => {
    const s = useGameStore.getState();
    if (s.status !== 'playing') return;

    if (roleRef.current === 'host') {
      if (action === 'submit') s.submitBurger();
      else if (action === 'pass') s.passOrder();
      else if (action === 'cancel') s.clearBurger();
      else if (isIngredient(action)) s.addIngredient(action);
      return;
    }

    if (roleRef.current !== 'guest') return;
    if (s.inputLockedAt > 0 && Date.now() - s.inputLockedAt < ORDER_REFRESH_DELAY_MS) return;

    let entry: Omit<PendingInput, 'seq' | 'sentAt'>;
    if (isIngredient(action)) {
      if (s.isFeverActive && s.feverIngredient && action !== s.feverIngredient) return;
      entry = { ingredient: action };
      const next = [...s.currentBurger, action];
      useGameStore.setState({
        currentBurger: next,
        ...(s.isFeverActive ? { feverStackCount: next.length } : {}),
      });
    } else if (action === 'submit') {
      if (s.currentBurger.length === 0) return;
      entry = { reset: true };
      useGameStore.setState({ currentBurger: [] });
    } else if (action === 'pass') {
      if (s.isFeverActive) return;
      entry = { reset: true };
      useGameStore.setState({ currentBurger: [] });
    } else {
      return;
    }

    inputSeqRef.current += 1;
    const seq = inputSeqRef.current;
    pendingRef.current = [...pendingRef.current, { seq, sentAt: Date.now(), ...entry }];
    channelRef.current?.send({
      type: 'broadcast',
      event: 'input',
      payload: { action, seq, playerId: playerIdRef.current },
    });
  }, []);

  const sendSignal = useCallback((event: RoomSignalEvent, payload: Record<string, unknown>) => {
    channelRef.current?.send({ type: 'broadcast', event, payload });
  }, []);

  return { dispatch, sendSignal };
}

// ─── 대전 모드 ──────────────────────────────────────
// 게임 종료 시 각자의 판정 근거
// died: HP 0으로 사망 / forfeit: 장시간 이탈로 기권 / won: 상대 사망·이탈로 승리 주장 / conceded: 상대 승리 주장 수신
export type VersusOutcome = 'died' | 'forfeit' | 'won' | 'conceded';

export interface OpponentState {
  hp: number;
  queueCount: number;
  score: number;
  combo: number;
  clearedCount: number;
  targetIngredients: Ingredient[]; // 상대방이 현재 완성해야 할 주문서의 목표 재료
  isFeverActive: boolean;
  feverStackCount: number;
  status: 'playing' | 'gameover';
  outcome?: VersusOutcome;
}

interface OpponentFeverResult {
  cycle: number;
  count: number;
}

const VERSUS_OUTCOMES: VersusOutcome[] = ['died', 'forfeit', 'won', 'conceded'];

export function useVersusRoom(
  roomId: string,
  playerId: string,
  onOpponentUpdate: (state: OpponentState) => void,
  onOpponentFeverResult?: (result: OpponentFeverResult) => void,
  onSignal?: RoomSignalHandler,
) {
  const onSignalRef = useRef(onSignal);
  useEffect(() => {
    onSignalRef.current = onSignal;
  });
  const channelRef = useRef<RealtimeChannel | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  // playerId를 ref로 관리: 채널을 재생성하지 않고 최신값을 핸들러에서 참조
  const playerIdRef = useRef(playerId);
  // 상대 메시지 마지막 수신 시각 (연결 끊김 감지용)
  const lastOpponentMsgAtRef = useRef(0);
  const addOrdersFromAttack = useGameStore((s) => s.addOrdersFromAttack);

  // playerId가 바뀌어도 채널은 유지하고 ref만 갱신
  useEffect(() => {
    playerIdRef.current = playerId;
  }, [playerId]);

  useEffect(() => {
    if (!roomId) return;

    const markOpponent = () => {
      lastOpponentMsgAtRef.current = Date.now();
    };

    const unmount = mountChannel(`room:${roomId}`, { config: { broadcast: { self: false } } }, (channel) => {
      bindSignals(channel, onSignalRef);

      // 상대방 상태 업데이트
      channel.on('broadcast', { event: 'state_update' }, ({ payload }) => {
        const p = payload as OpponentState & { playerId: string };
        if (p.playerId === playerIdRef.current) return;
        markOpponent();
        onOpponentUpdate({
          hp: Number(p.hp) || 0,
          queueCount: Number(p.queueCount) || 0,
          score: Number(p.score) || 0,
          combo: Number(p.combo) || 0,
          clearedCount: Number(p.clearedCount) || 0,
          targetIngredients: Array.isArray(p.targetIngredients)
            ? p.targetIngredients.filter(isIngredient)
            : [],
          isFeverActive: Boolean(p.isFeverActive),
          feverStackCount: Number(p.feverStackCount) || 0,
          status: p.status === 'gameover' ? 'gameover' : 'playing',
          outcome: VERSUS_OUTCOMES.includes(p.outcome as VersusOutcome) ? p.outcome : undefined,
        });
      });

      // 공격 이벤트 (상대 콤보 → 내 큐에 주문서 추가). count는 store에서 1~6으로 검증
      channel.on('broadcast', { event: 'attack' }, ({ payload }) => {
        const { count, attackType, fromPlayerId } = (payload ?? {}) as {
          count?: unknown;
          attackType?: unknown;
          fromPlayerId?: unknown;
        };
        if (fromPlayerId === playerIdRef.current) return;
        markOpponent();
        addOrdersFromAttack(
          Number(count),
          attackType === 'fever_delta' ? 'fever_delta' : 'combo',
        );
      });

      channel.on('broadcast', { event: 'fever_result' }, ({ payload }) => {
        const { playerId: fromPlayerId, cycle, count } = (payload ?? {}) as {
          playerId?: unknown;
          cycle?: unknown;
          count?: unknown;
        };
        if (fromPlayerId === playerIdRef.current) return;
        markOpponent();
        const c = Number(cycle);
        const n = Number(count);
        if (!Number.isInteger(c) || c <= 0 || !Number.isFinite(n) || n < 0) return;
        onOpponentFeverResult?.({ cycle: c, count: n });
      });

      // NOTE: postgres_changes는 이 채널에 섞지 않음 — 필터 검증 실패 시 채널 전체가 끊겨 broadcast가 깨짐.
      // 방 상태 변경은 useLobbyRoom 채널 + 폴링이 처리.

      // 채널 참조를 subscribe 전에 설정 (broadcast 미전송 시 REST fallback이 작동하도록)
      channelRef.current = channel;

      channel.subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          setIsConnected(true);
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setIsConnected(false);
        }
      });
    });

    return () => {
      channelRef.current = null;
      setIsConnected(false);
      unmount();
    };
  }, [roomId, onOpponentUpdate, onOpponentFeverResult, addOrdersFromAttack]); // playerId 제거 — ref로 관리

  // sendStateUpdate/sendAttack도 ref 사용 → 안정적인 함수 참조 유지
  const sendStateUpdate = useCallback((state: OpponentState) => {
    channelRef.current?.send({
      type: 'broadcast', event: 'state_update',
      payload: { ...state, playerId: playerIdRef.current },
    });
  }, []);

  const sendAttack = useCallback((count: number, attackType: 'combo' | 'fever_delta' = 'combo') => {
    channelRef.current?.send({
      type: 'broadcast', event: 'attack',
      payload: { count, attackType, fromPlayerId: playerIdRef.current },
    });
  }, []);

  const sendFeverResult = useCallback((cycle: number, count: number) => {
    channelRef.current?.send({
      type: 'broadcast', event: 'fever_result',
      payload: { cycle, count, playerId: playerIdRef.current },
    });
  }, []);

  const sendSignal = useCallback((event: RoomSignalEvent, payload: Record<string, unknown>) => {
    channelRef.current?.send({ type: 'broadcast', event, payload });
  }, []);

  return { sendStateUpdate, sendAttack, sendFeverResult, sendSignal, isConnected, lastOpponentMsgAtRef };
}

// ─── 대기실 실시간 동기화 ──────────────────────────
async function fetchRoomPlayers(roomId: string) {
  const { data } = await supabase
    .from('room_players')
    .select('player_id, ready, players(nickname)')
    .eq('room_id', roomId)
    .order('created_at', { ascending: true });
  return (data ?? []).map((rp) => ({
    playerId: rp.player_id as string,
    nickname: (rp.players as unknown as { nickname: string } | null)?.nickname ?? '...',
    ready: rp.ready as boolean,
  }));
}

type RoomStatus = 'waiting' | 'playing' | 'finished';

export function useLobbyRoom(roomId: string, options?: { onHostLeft?: () => void }) {
  const setPlayers = useRoomStore((s) => s.setPlayers);
  const setRoomStatus = useRoomStore((s) => s.setRoomStatus);
  const roomStatus = useRoomStore((s) => s.roomStatus);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const onHostLeftRef = useRef(options?.onHostLeft);
  useEffect(() => {
    onHostLeftRef.current = options?.onHostLeft;
  });

  // 채널은 roomId 기준으로 유지 — 게임 시작 후에도 'finished' 전환 / 시작 알림을 받기 위해
  useEffect(() => {
    if (!roomId) return;

    const unmount = mountChannel(`lobby:${roomId}`, undefined, (channel) => {
      // 상대가 시작 버튼을 누르면 즉시 알림 (postgres_changes/폴링 지연으로 인한 시작 시각 차이 최소화)
      // 방장이 대기실에서 나감 (방은 finished 처리됨) → 게스트에게 사유 안내
      channel.on('broadcast', { event: 'host_left' }, () => {
        if (useRoomStore.getState().roomStatus === 'waiting') onHostLeftRef.current?.();
      });

      channel.on('broadcast', { event: 'started' }, () => {
        if (useRoomStore.getState().roomStatus === 'waiting') setRoomStatus('playing');
      });

      // room_players 변경 감지
      channel.on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'room_players',
        filter: `room_id=eq.${roomId}`,
      }, async () => {
        if (useRoomStore.getState().roomStatus !== 'waiting') return;
        const players = await fetchRoomPlayers(roomId);
        setPlayers(players);
      });

      // rooms status 변경 감지 (실제 전환 이벤트만 수신)
      channel.on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'rooms',
        filter: `id=eq.${roomId}`,
      }, ({ new: row }) => {
        const status = row.status as RoomStatus;
        const current = useRoomStore.getState().roomStatus;
        if (status === current) return;
        // playing → waiting 같은 역행은 무시
        if (current === 'finished' || (current === 'playing' && status === 'waiting')) return;
        setRoomStatus(status);
      });

      channel.subscribe();
      channelRef.current = channel;
    });

    return () => {
      channelRef.current = null;
      unmount();
    };
  }, [roomId, setPlayers, setRoomStatus]);

  // 폴링: 대기 중에만 2초마다 (postgres_changes 누락 대비)
  useEffect(() => {
    if (!roomId || roomStatus !== 'waiting') return;

    let cancelled = false;
    // 초기 조회에서 이미 playing/finished인 방이면 roomStatus를 바꾸지 않음
    // (진입 로직의 만료/참가 판정과 충돌 방지) — 'waiting'을 본 뒤의 전환만 반영
    let sawWaiting = false;

    const poll = async () => {
      const players = await fetchRoomPlayers(roomId);
      if (cancelled) return;
      setPlayers(players);

      const room = await getRoomInfo(roomId);
      if (cancelled || !room) return;
      if (room.status === 'waiting') {
        sawWaiting = true;
      } else if (sawWaiting && useRoomStore.getState().roomStatus === 'waiting') {
        setRoomStatus(room.status as RoomStatus);
      }
    };

    poll();
    const interval = setInterval(poll, 2000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [roomId, roomStatus, setPlayers, setRoomStatus]);

  const notifyStarted = useCallback(() => {
    channelRef.current?.send({ type: 'broadcast', event: 'started', payload: {} });
  }, []);

  const notifyHostLeft = useCallback(() => {
    channelRef.current?.send({ type: 'broadcast', event: 'host_left', payload: {} });
  }, []);

  return { notifyStarted, notifyHostLeft };
}

// ─── 대기실 만료 (서버 기준) ─────────────────────────
// 클라이언트 시계/마운트 시점이 아니라 rooms.created_at 기준으로 만료 시점에 서버 RPC로 확인.
// join_room_if_available RPC가 10분 초과 시 방을 finished로 바꾸고 'expired'를 반환한다.
export function useLobbyExpiry(
  roomId: string,
  playerId: string | null,
  active: boolean,
  onExpired: () => void,
) {
  const onExpiredRef = useRef(onExpired);
  useEffect(() => {
    onExpiredRef.current = onExpired;
  });

  useEffect(() => {
    if (!active || !roomId || !playerId) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const check = async () => {
      try {
        await joinRoom(roomId, playerId); // already_joined → 아직 유효
        if (!cancelled) timer = setTimeout(check, 15000);
      } catch (error) {
        if (cancelled) return;
        const code = (error as Error & { code?: string }).code ?? (error as Error).message;
        if (code === 'expired' || code === 'not_found' || code === 'room_full') {
          onExpiredRef.current();
        } else if (code !== 'not_waiting') {
          timer = setTimeout(check, 15000);
        }
        // not_waiting: 시작/종료됨 → 대기실 폴링이 상태 전환 처리
      }
    };

    getRoomInfo(roomId).then((room) => {
      if (cancelled || !room) return;
      const createdAt = Date.parse(room.created_at);
      const remaining = Number.isFinite(createdAt)
        ? createdAt + LOBBY_TTL_MS - Date.now()
        : LOBBY_TTL_MS;
      // 시계 오차 대비: 최소 5초, 최대 10분 후 서버에 확인
      const delay = Math.min(LOBBY_TTL_MS, Math.max(5000, remaining + 1000));
      timer = setTimeout(check, delay);
    });

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [roomId, playerId, active]);
}
