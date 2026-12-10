"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useParams, useRouter } from "next/navigation";
import { usePlayerStore } from "@/stores/playerStore";
import { useRoomStore } from "@/stores/roomStore";
import { useGameStore } from "@/stores/gameStore";
import { useGameLoop } from "@/hooks/useGameLoop";
import { useDocumentClass } from "@/hooks/useDocumentClass";
import { useGameHaptics } from "@/hooks/useGameHaptics";
import { useGameSound } from "@/hooks/useGameSound";
import { useKeyboard } from "@/hooks/useKeyboard";
import { useRealUnmount } from "@/hooks/useRealUnmount";
import { useRematch } from "@/hooks/useRematch";
import {
  useVersusRoom,
  useLobbyRoom,
  useLobbyExpiry,
  PEER_TIMEOUT_MS,
  type OpponentState,
  type VersusOutcome,
  type RoomSignalHandler,
} from "@/hooks/useRoom";
import {
  supabase,
  getRoomInfo,
  ensureRoomMembership,
  finishRoom,
  markRoomFinishedBeacon,
  leaveRoom,
  leaveRoomBeacon,
} from "@/lib/supabase";
import { HOSTED_ROOM_SESSION_KEY, NICKNAME_STORAGE_KEY, HP_INIT } from "@/lib/constants";
import HpBar from "@/components/game/HpBar";
import ScoreBoard from "@/components/game/ScoreBoard";
import InputPanel from "@/components/game/InputPanel";
import GameOverScreen from "@/components/game/GameOverScreen";
import CountdownScreen from "@/components/game/CountdownScreen";
import ComboPopup from "@/components/game/ComboPopup";
import FeverResultPopup from "@/components/game/FeverResultPopup";
import JudgementPopup from "@/components/game/JudgementPopup";
import AttackSentBanner from "@/components/game/AttackSentBanner";
import AttackReceivedOverlay from "@/components/game/AttackReceivedOverlay";
import AttackProjectileLayer, {
  type AttackProjectilePulse,
} from "@/components/game/AttackProjectileLayer";
import MiniBurgerPreview from "@/components/game/MiniBurgerPreview";
import RoomLobby, { InviteLink } from "@/components/game/RoomLobby";
import RoomStatusScreen, {
  reasonFromRoomError,
  type RoomFailReason,
} from "@/components/game/RoomStatusScreen";
import { useLocale } from "@/providers/LocaleProvider";

// 탭을 이 시간 이상 숨기면(백그라운드) 복귀 시 기권 처리 — 상대 연결 끊김 판정(PEER_TIMEOUT_MS)보다 짧게
const HIDDEN_FORFEIT_MS = 4000;
// 내가 먼저 끝났을 때 상대의 최종 상태(outcome)를 기다리는 최대 시간
const RESULT_SETTLE_MS = 1500;

interface ResultStats {
  clearedCount: number;
  score: number;
}

// 동시 사망/동시 승리 주장 시 결정론적 판정 (양쪽 클라이언트가 같은 결과를 계산)
function tieBreak(
  me: ResultStats,
  them: ResultStats,
  myId: string,
  theirId: string,
): "win" | "loss" {
  if (me.clearedCount !== them.clearedCount) {
    return me.clearedCount > them.clearedCount ? "win" : "loss";
  }
  if (me.score !== them.score) return me.score > them.score ? "win" : "loss";
  return myId < theirId ? "win" : "loss";
}

function resolveVersusResult(
  mine: VersusOutcome,
  theirs: VersusOutcome | null,
  me: ResultStats,
  them: ResultStats,
  myId: string,
  theirId: string,
): { result: "win" | "loss"; byTieBreak: boolean } {
  const tie = () => ({ result: tieBreak(me, them, myId, theirId), byTieBreak: true });
  if (mine === "forfeit" || mine === "conceded") return { result: "loss", byTieBreak: false };
  if (mine === "won") {
    return theirs === "won" ? tie() : { result: "win", byTieBreak: false };
  }
  // mine === "died"
  if (theirs === "died") return tie();
  if (theirs === "forfeit" || theirs === "conceded") return { result: "win", byTieBreak: false };
  return { result: "loss", byTieBreak: false }; // 상대가 아직 playing 이거나 승리를 주장
}

function mapFeverDiffToAttack(diff: number): number {
  if (diff >= 9) return 3;
  if (diff >= 6) return 2;
  if (diff >= 3) return 1;
  return 0;
}

export default function VersusGamePage() {
  const params = useParams();
  const roomId = params.roomId as string;
  const router = useRouter();

  const {
    playerId,
    nickname,
    setNickname,
    saveNickname,
    initSession,
    isInitialized,
  } = usePlayerStore();
  const {
    players,
    roomStatus,
    joinExisting,
    setReady,
    startGame,
    setRoomStatus,
    reset: resetRoom,
  } = useRoomStore();
  const {
    status: gameStatus,
    hp,
    score,
    combo,
    orders,
    clearedCount,
    isFeverActive,
    feverStackCount,
    lastFeverResultCount,
    lastFeverResultCycle,
    feverResultSeq,
    startGame: startLocalGame,
    forceGameOver,
    wrongFlashCount,
    resetGame,
  } = useGameStore();

  const attackReceivedFlashCount = useGameStore(
    (s) => s.attackReceivedFlashCount,
  );
  const attackReceivedCount = useGameStore((s) => s.attackReceivedCount);
  const attackReceivedType = useGameStore((s) => s.attackReceivedType);

  const { t } = useLocale();
  useDocumentClass("is-ingame");
  useGameHaptics();
  useGameSound();
  const [opponent, setOpponent] = useState<OpponentState>({
    hp: HP_INIT,
    queueCount: 3,
    score: 0,
    combo: 0,
    clearedCount: 0,
    targetIngredients: [],
    isFeverActive: false,
    feverStackCount: 0,
    status: "playing",
  });
  const [joined, setJoined] = useState(false);
  const [failReason, setFailReason] = useState<RoomFailReason | null>(null);
  const expired = failReason !== null;
  const fail = useCallback((reason: RoomFailReason) => {
    setFailReason((prev) => prev ?? reason);
  }, []);
  const [countingDown, setCountingDown] = useState(false);
  const [versusResult, setVersusResult] = useState<"win" | "loss" | null>(null);
  const versusResultRef = useRef<"win" | "loss" | null>(null);
  const [nicknameInput, setNicknameInput] = useState("");
  const [attackSent, setAttackSent] = useState<{
    id: number;
    count: number;
    type: "combo" | "fever_delta";
  } | null>(null);
  const [attackShaking, setAttackShaking] = useState(false);
  const [shaking, setShaking] = useState(false);
  const [opponentFeverResultTick, setOpponentFeverResultTick] = useState(0);
  const [projectiles, setProjectiles] = useState<AttackProjectilePulse[]>([]);
  const [forcedTerminationWin, setForcedTerminationWin] = useState(false);
  const [resultNotice, setResultNotice] = useState<string | null>(null);
  // 승리 사유 (강제 종료 경로): 상대 연결 끊김 / 상대가 나감
  const winReasonRef = useRef<"disconnected" | "left" | null>(null);
  const exitingRef = useRef(false);
  const roomCreatedAtRef = useRef(0);
  const [hostId, setHostId] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  // 다시 하기로 새 방 이동 중 (이전 방 정리 동작 생략 + 화면 깜빡임 방지)
  const [leaving, setLeaving] = useState(false);
  const leavingRef = useRef(false);
  const signalHandlerRef = useRef<RoomSignalHandler | undefined>(undefined);
  const [isMember, setIsMember] = useState(false);

  const attackSentIdRef = useRef(0);
  const projectileIdRef = useRef(0);
  const attackSentTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attackShakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const opponentPanelRef = useRef<HTMLDivElement | null>(null);
  const myHudRef = useRef<HTMLDivElement | null>(null);
  const prevComboRef = useRef(0);
  const lastSendRef = useRef(0);
  const finishedRef = useRef(false);
  const gameStatusRef = useRef(gameStatus);
  const myFeverResultsRef = useRef<Record<number, number>>({});
  const opponentFeverResultsRef = useRef<Record<number, number>>({});
  const resolvedFeverCycleRef = useRef<Set<number>>(new Set());
  const feverAttackCooldownUntilRef = useRef(0);
  const feverAttackTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const myOutcomeRef = useRef<VersusOutcome | null>(null);
  const hiddenAtRef = useRef(0); // 게임 중 탭이 숨겨진 시각 (0 = 보이는 중)
  const opponentRef = useRef<OpponentState | null>(null);
  const resultSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aliveRef = useRef(true);
  const roomStatusRef = useRef(roomStatus);
  const playerIdRef = useRef(playerId);
  useEffect(() => {
    gameStatusRef.current = gameStatus;
  }, [gameStatus]);
  useEffect(() => {
    roomStatusRef.current = roomStatus;
  }, [roomStatus]);
  useEffect(() => {
    playerIdRef.current = playerId;
  }, [playerId]);

  const showAttackBanner = useCallback((count: number, type: "combo" | "fever_delta") => {
    if (attackSentTimer.current) clearTimeout(attackSentTimer.current);
    attackSentIdRef.current += 1;
    setAttackSent({
      id: attackSentIdRef.current,
      count,
      type,
    });
    attackSentTimer.current = setTimeout(() => setAttackSent(null), 1300);
  }, []);

  const emitProjectile = useCallback((
    direction: "outgoing" | "incoming",
    type: "combo" | "fever_delta",
    count: number,
  ) => {
    if (count <= 0 || typeof window === "undefined") return;

    const getCenter = (
      el: HTMLElement | null,
      fallback: { x: number; y: number },
    ) => {
      if (!el) return fallback;
      const rect = el.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    };

    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const myCenter = getCenter(myHudRef.current, {
      x: viewportW * 0.5,
      y: viewportH * 0.78,
    });
    const opponentCenter = getCenter(opponentPanelRef.current, {
      x: viewportW * 0.5,
      y: viewportH * 0.18,
    });

    projectileIdRef.current += 1;
    setProjectiles((prev) => [
      ...prev,
      {
        id: projectileIdRef.current,
        count,
        type,
        direction,
        from: direction === "outgoing" ? myCenter : opponentCenter,
        to: direction === "outgoing" ? opponentCenter : myCenter,
      },
    ]);
  }, []);

  const handleProjectileDone = useCallback((id: number) => {
    setProjectiles((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const tryResolveFeverDelta = useCallback((cycle: number, sendAttackFn: (count: number, type?: "combo" | "fever_delta") => void) => {
    if (resolvedFeverCycleRef.current.has(cycle)) return;
    const myCount = myFeverResultsRef.current[cycle];
    const opponentCount = opponentFeverResultsRef.current[cycle];
    if (myCount === undefined || opponentCount === undefined) return;

    resolvedFeverCycleRef.current.add(cycle);
    delete myFeverResultsRef.current[cycle];
    delete opponentFeverResultsRef.current[cycle];

    const attackCount = mapFeverDiffToAttack(myCount - opponentCount);
    if (attackCount <= 0) return;

    // 쿨다운(2초) 중이면 버리지 않고 쿨다운이 끝난 뒤 전송
    const now = Date.now();
    const wait = Math.max(0, feverAttackCooldownUntilRef.current - now);
    feverAttackCooldownUntilRef.current = now + wait + 2000;

    const fire = () => {
      if (useGameStore.getState().status !== "playing") return;
      sendAttackFn(attackCount, "fever_delta");
      showAttackBanner(attackCount, "fever_delta");
      emitProjectile("outgoing", "fever_delta", attackCount);
    };
    if (wait > 0) feverAttackTimersRef.current.push(setTimeout(fire, wait));
    else fire();
  }, [showAttackBanner, emitProjectile]);

  useEffect(() => {
    const feverAttackTimers = feverAttackTimersRef.current; // 배열 자체는 유지되고 push만 됨
    return () => {
      if (attackSentTimer.current) clearTimeout(attackSentTimer.current);
      if (attackShakeTimer.current) clearTimeout(attackShakeTimer.current);
      if (shakeTimer.current) clearTimeout(shakeTimer.current);
      feverAttackTimers.forEach(clearTimeout);
    };
  }, []);

  // 새 방 페이지는 항상 깨끗한 게임 상태에서 시작 (이전 판의 잔여 상태가 남아 있으면 초기화)
  useEffect(() => {
    if (useGameStore.getState().status !== "idle") useGameStore.getState().resetGame();
  }, []);

  useEffect(() => {
    initSession();
  }, [initSession]);

  useEffect(() => {
    if (!isInitialized) return;
    const saved = localStorage.getItem(NICKNAME_STORAGE_KEY);
    setNicknameInput(saved ?? nickname);
  }, [isInitialized, nickname]);

  useEffect(() => {
    if (!isInitialized || !playerId || joined) return;
    setJoined(true);
    // 새로고침 직후 이전 페이지의 leave beacon이 늦게 도착해 내 행이 지워졌을 수 있음 → 한 번 더 확인
    const scheduleMembershipCheck = () => {
      setTimeout(() => {
        if (!aliveRef.current || roomStatusRef.current !== "waiting") return;
        ensureRoomMembership(roomId, playerId).catch(() => {});
      }, 1500);
    };

    const join = async () => {
      try {
        const room = await getRoomInfo(roomId);
        if (!room) {
          fail("not_found");
          return;
        }
        if (room.status === "finished") {
          fail("finished");
          return;
        }
        roomCreatedAtRef.current = Date.parse(room.created_at) || Date.now();
        setHostId(
          room.host_player_id ??
            (sessionStorage.getItem(HOSTED_ROOM_SESSION_KEY) === roomId ? playerId : null),
        );

        const { data: myRow } = await supabase
          .from("room_players")
          .select("player_id")
          .eq("room_id", roomId)
          .eq("player_id", playerId)
          .maybeSingle();

        if (myRow) {
          if (room.status === "playing" && useRoomStore.getState().roomStatus !== "playing") {
            fail("in_progress");
            return;
          }
          setIsMember(true);
          if (room.status === "waiting") scheduleMembershipCheck();
          return;
        }

        if (room.status === "playing") {
          fail("in_progress");
          return;
        }

        const { count } = await supabase
          .from("room_players")
          .select("player_id", { count: "exact", head: true })
          .eq("room_id", roomId);

        if (count !== null && count >= 2) {
          fail("full");
          return;
        }

        await joinExisting(roomId, playerId, nickname);
        setIsMember(true);
        scheduleMembershipCheck();
      } catch (error) {
        fail(reasonFromRoomError(error) ?? "not_found");
      }
    };
    join();
  }, [isInitialized, playerId, joined, roomId, nickname, joinExisting, fail]);

  const handleOpponentUpdate = useCallback((state: OpponentState) => {
    setOpponent(state);
  }, []);

  const handleOpponentFeverResult = useCallback(
    (result: { cycle: number; count: number }) => {
      opponentFeverResultsRef.current[result.cycle] = result.count;
      setOpponentFeverResultTick((n) => n + 1);
    },
    [],
  );

  const {
    sendStateUpdate,
    sendAttack,
    sendFeverResult,
    sendSignal,
    isConnected,
    lastOpponentMsgAtRef,
  } = useVersusRoom(
    roomId,
    playerId ?? "",
    handleOpponentUpdate,
    handleOpponentFeverResult,
    (event, payload) => signalHandlerRef.current?.(event, payload),
  );

  const navigateToRoom = useCallback(
    (nextRoomId: string) => {
      leavingRef.current = true;
      setLeaving(true);
      resetGame();
      resetRoom();
      router.push(`/game/versus/${nextRoomId}`);
    },
    [resetGame, resetRoom, router],
  );
  const rematch = useRematch({
    mode: "versus",
    playerId,
    partnerId: players.find((p) => p.playerId !== playerId)?.playerId ?? null,
    sendSignal,
    navigateToRoom,
  });
  useEffect(() => {
    signalHandlerRef.current = rematch.handleSignal;
  }, [rematch.handleSignal]);

  const { notifyStarted, notifyHostLeft } = useLobbyRoom(roomId, {
    onHostLeft: () => fail("host_left"),
  });
  useGameLoop();
  useLobbyExpiry(
    roomId,
    playerId,
    isMember && roomStatus === "waiting" && !expired,
    () => fail("expired"),
  );
  useKeyboard({ enabled: gameStatus === "playing" });

  const handleCountdownComplete = useCallback(() => {
    setCountingDown(false);
    startLocalGame("versus");
  }, [startLocalGame]);

  useEffect(() => {
    if (roomStatus === "playing" && gameStatus === "idle") {
      setCountingDown(true);
    }
  }, [roomStatus, gameStatus]);

  useEffect(() => {
    if (isConnected) {
      lastSendRef.current = 0;
    }
  }, [isConnected]);

  useEffect(() => {
    if (gameStatus !== "playing") return;

    const now = Date.now();
    if (now - lastSendRef.current >= 100) {
      lastSendRef.current = now;
      sendStateUpdate({
        hp,
        queueCount: orders.length,
        score,
        combo,
        clearedCount,
        targetIngredients: orders[0]?.ingredients ?? [],
        isFeverActive,
        feverStackCount,
        status: "playing",
      });
    }

    const comboAttackBlocked = isFeverActive || opponent.isFeverActive;
    if (!comboAttackBlocked) {
      if (combo === 0 && prevComboRef.current > 0) {
        const remaining = prevComboRef.current % 6;
        if (remaining > 0) {
          sendAttack(remaining, "combo");
          showAttackBanner(remaining, "combo");
          emitProjectile("outgoing", "combo", remaining);
        }
      } else if (combo > 0) {
        const prevChunks = Math.floor(prevComboRef.current / 6);
        const curChunks = Math.floor(combo / 6);
        if (curChunks > prevChunks) {
          sendAttack(6, "combo");
          showAttackBanner(6, "combo");
          emitProjectile("outgoing", "combo", 6);
        }
      }
    }
    prevComboRef.current = combo;
  }, [
    hp,
    orders,
    combo,
    clearedCount,
    gameStatus,
    score,
    isFeverActive,
    feverStackCount,
    opponent.isFeverActive,
    sendStateUpdate,
    sendAttack,
    showAttackBanner,
    emitProjectile,
  ]);

  useEffect(() => {
    if (feverResultSeq === 0 || lastFeverResultCycle <= 0) return;
    myFeverResultsRef.current[lastFeverResultCycle] = lastFeverResultCount;
    sendFeverResult(lastFeverResultCycle, lastFeverResultCount);
    tryResolveFeverDelta(lastFeverResultCycle, sendAttack);
  }, [
    feverResultSeq,
    lastFeverResultCycle,
    lastFeverResultCount,
    sendFeverResult,
    sendAttack,
    tryResolveFeverDelta,
  ]);

  useEffect(() => {
    for (const key of Object.keys(opponentFeverResultsRef.current)) {
      tryResolveFeverDelta(Number(key), sendAttack);
    }
  }, [opponentFeverResultTick, sendAttack, tryResolveFeverDelta]);

  // 게임 종료 상태 전송 (판정 근거 outcome 포함). broadcast 유실 대비 1초 간격으로 5회 재전송
  useEffect(() => {
    if (gameStatus !== "gameover") return;
    if (!myOutcomeRef.current) myOutcomeRef.current = "died";
    const s = useGameStore.getState();
    const finalState: OpponentState = {
      hp: s.hp,
      queueCount: 0,
      score: s.score,
      combo: s.combo,
      clearedCount: s.clearedCount,
      targetIngredients: [],
      isFeverActive: false,
      feverStackCount: 0,
      status: "gameover",
      outcome: myOutcomeRef.current,
    };
    sendStateUpdate(finalState);
    let resent = 0;
    const resend = setInterval(() => {
      resent += 1;
      sendStateUpdate(finalState);
      if (resent >= 5) clearInterval(resend);
    }, 1000);

    if (!finishedRef.current) {
      finishedRef.current = true;
      finishRoom(roomId).catch(() => {});
    }
    return () => clearInterval(resend);
  }, [gameStatus, sendStateUpdate, roomId]);

  useEffect(() => {
    if (attackReceivedFlashCount === 0) return;
    if (attackShakeTimer.current) clearTimeout(attackShakeTimer.current);
    setAttackShaking(true);
    attackShakeTimer.current = setTimeout(() => setAttackShaking(false), 620);
    emitProjectile("incoming", attackReceivedType, attackReceivedCount);
  }, [
    attackReceivedFlashCount,
    attackReceivedCount,
    attackReceivedType,
    emitProjectile,
  ]);

  useEffect(() => {
    if (wrongFlashCount === 0) return;
    if (shakeTimer.current) clearTimeout(shakeTimer.current);
    setShaking(true);
    shakeTimer.current = setTimeout(() => setShaking(false), 420);
  }, [wrongFlashCount]);

  useEffect(() => {
    const markFinished = () => {
      if (gameStatusRef.current === "playing" && !finishedRef.current) {
        finishedRef.current = true;
        markRoomFinishedBeacon(roomId);
      }
    };
    window.addEventListener("beforeunload", markFinished);
    window.addEventListener("pagehide", markFinished);
    return () => {
      window.removeEventListener("beforeunload", markFinished);
      window.removeEventListener("pagehide", markFinished);
    };
  }, [roomId]);

  // Leaving lobby before game start → remove my seat row
  useEffect(() => {
    if (!playerId) return;
    const leaveWaitingRoom = () => {
      if (roomStatusRef.current === "waiting") {
        leaveRoomBeacon(roomId, playerId);
      }
    };
    window.addEventListener("beforeunload", leaveWaitingRoom);
    window.addEventListener("pagehide", leaveWaitingRoom);
    return () => {
      window.removeEventListener("beforeunload", leaveWaitingRoom);
      window.removeEventListener("pagehide", leaveWaitingRoom);
    };
  }, [roomId, playerId]);

  // 실제 언마운트(SPA 이동) 시: 대기실 이탈 / 게임 중 이탈 처리 후 store 초기화
  // (StrictMode의 가짜 언마운트에서는 실행되지 않음 → 마운트 중 상태 초기화/빈 화면 문제 방지)
  useRealUnmount(() => {
    aliveRef.current = false;
    if (leavingRef.current) {
      // 다시 하기로 이동 — store는 이동 직전에 이미 초기화함
      return;
    }
    const pid = playerIdRef.current;
    if (pid && roomStatusRef.current === "waiting") {
      leaveRoom(roomId, pid).catch(() => {});
      leaveRoomBeacon(roomId, pid);
    }
    if (gameStatusRef.current === "playing" && !finishedRef.current) {
      finishedRef.current = true;
      markRoomFinishedBeacon(roomId);
    }
    // 미처리 시 다음 게임이 이전 게임의 상태(HP, 주문 등)로 시작되는 버그 방지
    resetGame();
    resetRoom();
  });

  // 시작 전 방 종료 → 사유 화면 (10분 전이면 방장 이탈로 판단 — broadcast 유실 대비)
  useEffect(() => {
    if (roomStatus !== "finished" || gameStatus !== "idle" || countingDown) return;
    const age = Date.now() - roomCreatedAtRef.current;
    fail(roomCreatedAtRef.current > 0 && age < 10 * 60 * 1000 - 5000 ? "host_left" : "expired");
  }, [roomStatus, gameStatus, countingDown, fail]);

  // 내 게임 종료 사유를 기록하고 종료 (이미 기록돼 있으면 무시)
  // 탭을 오래 숨긴 상태에서 승리 조건이 오면 승리 대신 기권 (AFK 승리 방지)
  const endWithOutcome = useCallback(
    (outcome: VersusOutcome) => {
      if (myOutcomeRef.current) return;
      const afk =
        hiddenAtRef.current > 0 && Date.now() - hiddenAtRef.current > HIDDEN_FORFEIT_MS;
      myOutcomeRef.current = outcome === "won" && afk ? "forfeit" : outcome;
      forceGameOver();
    },
    [forceGameOver],
  );

  const opponentId = players.find((p) => p.playerId !== playerId)?.playerId ?? "";

  useEffect(() => {
    opponentRef.current = opponent;
  }, [opponent]);

  // 승패 판정: 내 outcome + 상대 outcome 기준. 동시 사망 등은 tieBreak로 양쪽이 같은 결과.
  // 상대의 최종 상태가 아직 안 왔으면 최대 1.5초 기다렸다가 한 번만 확정 (결과 화면 뒤집힘/점수 중복 저장 방지)
  useEffect(() => {
    if (gameStatus !== "gameover" || versusResultRef.current) return;

    const finalize = () => {
      if (versusResultRef.current) return;
      const opp = opponentRef.current ?? opponent;
      const s = useGameStore.getState();
      const mineOutcome = myOutcomeRef.current ?? "died";
      const theirsOutcome = opp.status === "gameover" ? (opp.outcome ?? "died") : null;
      const { result, byTieBreak } = resolveVersusResult(
        mineOutcome,
        theirsOutcome,
        { clearedCount: s.clearedCount, score: s.score },
        { clearedCount: opp.clearedCount, score: opp.score },
        playerId ?? "",
        opponentId,
      );

      // 결과 사유 안내
      let notice: string | null = null;
      if (mineOutcome === "forfeit" && !exitingRef.current) notice = t.reasonYouForfeited;
      else if (winReasonRef.current === "disconnected") notice = t.opponentDisconnected;
      else if (winReasonRef.current === "left" && theirsOutcome === null) notice = t.reasonOpponentLeft;
      else if (theirsOutcome === "forfeit") notice = t.reasonOpponentForfeited;
      else if (byTieBreak) notice = t.reasonTieBreak;
      setResultNotice(notice);

      versusResultRef.current = result;
      setVersusResult(result);
    };

    const mine = myOutcomeRef.current ?? "died";
    const decisive =
      mine === "forfeit" || mine === "conceded" || opponent.status === "gameover";
    if (decisive) {
      finalize();
    } else if (!resultSettleTimerRef.current) {
      resultSettleTimerRef.current = setTimeout(finalize, RESULT_SETTLE_MS);
    }
  }, [gameStatus, opponent, playerId, opponentId, t]);

  useEffect(() => {
    return () => {
      if (resultSettleTimerRef.current) clearTimeout(resultSettleTimerRef.current);
    };
  }, []);

  // 상대 게임 종료 수신 → 상대가 승리를 주장했으면 패배, 아니면(사망/기권) 승리
  useEffect(() => {
    if (opponent.status !== "gameover" || gameStatus !== "playing") return;
    endWithOutcome(opponent.outcome === "won" ? "conceded" : "won");
  }, [opponent.status, opponent.outcome, gameStatus, endWithOutcome]);

  // 게임 중 방이 종료됨(상대 이탈/종료) → 승리
  useEffect(() => {
    if (roomStatus === "finished" && gameStatus === "playing" && !myOutcomeRef.current) {
      setForcedTerminationWin(true);
      winReasonRef.current = "left";
      endWithOutcome("won");
    }
  }, [roomStatus, gameStatus, endWithOutcome]);

  // 게임 중 상대방이 강제 이탈하면 broadcast가 끊겨 opponent 상태를 받지 못함.
  // DB room status를 3초마다 폴링해 "finished"가 되면 setRoomStatus → 위 effect가 승리 처리.
  useEffect(() => {
    if (gameStatus !== "playing") return;
    const poll = setInterval(async () => {
      if (myOutcomeRef.current) return;
      const room = await getRoomInfo(roomId);
      if (room?.status === "finished") {
        setRoomStatus("finished");
      }
    }, 3000);
    return () => clearInterval(poll);
  }, [gameStatus, roomId, setRoomStatus]);

  // 연결 끊김 감지: 내 탭이 보이는 상태에서 상대 메시지가 PEER_TIMEOUT_MS 이상 없으면 승리 처리
  // (상대 탭이 백그라운드로 가면 rAF가 멈춰 상태 전송도 멈춤 → 기존에는 내가 HP 소진으로 패배했음)
  useEffect(() => {
    if (gameStatus !== "playing") return;
    const startedAt = Date.now();
    const watchdog = setInterval(() => {
      if (document.visibilityState !== "visible" || myOutcomeRef.current) return;
      const lastHeard = Math.max(lastOpponentMsgAtRef.current, startedAt);
      if (Date.now() - lastHeard > PEER_TIMEOUT_MS) {
        setForcedTerminationWin(true);
        winReasonRef.current = "disconnected";
        endWithOutcome("won");
      }
    }, 1000);
    return () => clearInterval(watchdog);
  }, [gameStatus, lastOpponentMsgAtRef, endWithOutcome]);

  // 내 탭을 HIDDEN_FORFEIT_MS 이상 숨겼다가 돌아오면 기권 (숨긴 동안 내 게임이 멈춰 있어 공정하지 않음)
  useEffect(() => {
    if (gameStatus !== "playing") return;
    hiddenAtRef.current = document.visibilityState === "hidden" ? Date.now() : 0;
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        hiddenAtRef.current = Date.now();
        return;
      }
      const hiddenAt = hiddenAtRef.current;
      hiddenAtRef.current = 0;
      if (hiddenAt && Date.now() - hiddenAt > HIDDEN_FORFEIT_MS) {
        endWithOutcome("forfeit");
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [gameStatus, endWithOutcome]);

  const handleReady = async () => {
    if (!playerId) return;
    const trimmed = nicknameInput.trim();
    if (trimmed && trimmed !== nickname) {
      setNickname(trimmed);
      await saveNickname();
    }
    await setReady(roomId, playerId);
  };

  const handleStart = async () => {
    if (!playerId) return;
    try {
      await startGame(roomId, playerId);
      notifyStarted();
      setRoomStatus("playing");
    } catch (error) {
      const code = (error as Error & { code?: string }).code ?? (error as Error).message;
      if (code === "expired") {
        setRoomStatus("finished");
        fail("expired");
      } else if (code === "not_waiting") {
        setRoomStatus("playing");
      }
    }
  };

  const opponentEntry = players.find((p) => p.playerId !== playerId);

  // 게임 중 나가기 → 기권 처리 후 메인으로
  const handleExit = () => {
    if (gameStatus === "playing") {
      if (!window.confirm(t.exitConfirmVersus)) return;
      exitingRef.current = true;
      endWithOutcome("forfeit");
    }
    router.push("/");
  };

  if (leaving) {
    return (
      <div className="multi-hub">
        <div className="room-lobby">
          <p className="room-lobby__desc">{t.joiningRoom}</p>
        </div>
      </div>
    );
  }

  if (failReason) return <RoomStatusScreen reason={failReason} />;

  if (roomStatus === "waiting") {
    if (!isMember) {
      return (
        <div className="multi-hub">
          <div className="room-lobby">
            <p className="room-lobby__title">{t.versusLobby}</p>
            <p className="room-lobby__desc">{t.joiningRoom}</p>
          </div>
        </div>
      );
    }
    const amHost = Boolean(hostId && hostId === playerId);
    const inviteUrl = typeof window !== "undefined" ? `${window.location.origin}/game/versus/${roomId}` : "";
    const copyInvite = async () => {
      try {
        await navigator.clipboard.writeText(inviteUrl);
        setCopyState("copied");
      } catch {
        setCopyState("failed");
      }
    };
    // 방장이 대기실을 나가면 방을 닫고 게스트에게 알림
    const handleCancel = async () => {
      if (amHost && playerId) {
        notifyHostLeft();
        await Promise.all([
          leaveRoom(roomId, playerId).catch(() => {}),
          finishRoom(roomId).catch(() => {}),
        ]);
      }
      router.push("/");
    };
    return (
      <RoomLobby
        title={t.versusLobby}
        hostId={hostId}
        invite={amHost ? <InviteLink url={inviteUrl} copyState={copyState} onCopy={copyInvite} /> : null}
        notice={amHost ? t.keepLobbyOpenNotice : null}
        ruleHint={t.versusRuleHint}
        players={players}
        playerId={playerId}
        myNickname={nicknameInput.trim() || nickname}
        nickname={{ value: nicknameInput, onChange: setNicknameInput, inputId: "vs-nickname" }}
        onReady={handleReady}
        onUnready={() => playerId && setReady(roomId, playerId, false).catch(() => {})}
        onStart={handleStart}
        onCancel={handleCancel}
      />
    );
  }

  return (
    <div
      className={`ingame${attackShaking ? " ingame--attack-shake" : ""}${shaking ? " ingame--shake" : ""}`}
      style={{ display: "flex", flexDirection: "column" }}
    >
      {countingDown && <CountdownScreen onComplete={handleCountdownComplete} />}
      {gameStatus !== "gameover" && <JudgementPopup />}
      <ComboPopup />
      <FeverResultPopup />
      <AttackSentBanner attackInfo={attackSent} />
      <AttackReceivedOverlay />
      <AttackProjectileLayer pulses={projectiles} onDone={handleProjectileDone} />
      {gameStatus !== "gameover" && (
        <button className="ingame__exit-btn" onClick={handleExit}>
          {t.exitGame}
        </button>
      )}

      <div className="versus-opponent" ref={opponentPanelRef}>
        <span className="versus-opponent__name">
          {opponentEntry?.nickname ?? t.opponent}
        </span>
        <span className="versus-opponent__hp">HP {Math.ceil(opponent.hp)}</span>
        <span className="versus-opponent__cleared">
          ✓ {opponent.clearedCount} {t.clearsLabel}
        </span>
        <span className="versus-opponent__score">
          {opponent.score.toLocaleString()}
        </span>
        {opponent.status === "gameover" ? (
          <span
            className={
              opponent.outcome === "won"
                ? "versus-opponent__combo"
                : "versus-opponent__gameover"
            }
          >
            {opponent.outcome === "won" ? t.opponentWonShort : t.opponentGameOver}
          </span>
        ) : gameStatus === "gameover" && versusResult === "win" && forcedTerminationWin ? (
          <span className="versus-opponent__gameover">{t.opponentLeftShort}</span>
        ) : opponent.isFeverActive ? (
          <span className="versus-opponent__combo">
            FEVER x{opponent.feverStackCount}
          </span>
        ) : opponent.combo >= 2 ? (
          <span className="versus-opponent__combo">
            {opponent.combo}
            {t.comboSuffix}
          </span>
        ) : null}
        <MiniBurgerPreview ingredients={opponent.targetIngredients} />
      </div>

      <div className="top-display" ref={myHudRef}>
        <HpBar hp={hp} />
        <ScoreBoard score={score} />
      </div>
      <InputPanel />
      {gameStatus === "gameover" && versusResult === null && (
        <div className="countdown-overlay">
          <span className="countdown-number countdown-number--message">
            {t.checkingResult}
          </span>
        </div>
      )}
      {gameStatus === "gameover" && versusResult !== null && (
        <GameOverScreen
          versusResult={versusResult}
          notice={resultNotice ?? undefined}
          versusStats={{
            me: { score, clearedCount },
            opponent: {
              name: opponentEntry?.nickname ?? t.opponent,
              score: opponent.score,
              clearedCount: opponent.clearedCount,
            },
          }}
          rematch={{
            onRequest: rematch.request,
            busy: rematch.busy,
            partnerWants: rematch.partnerWants,
            failed: rematch.failed,
          }}
        />
      )}
    </div>
  );
}
