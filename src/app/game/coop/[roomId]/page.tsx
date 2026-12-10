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
import { useRealUnmount } from "@/hooks/useRealUnmount";
import { useRematch } from "@/hooks/useRematch";
import {
  useCoopRoom,
  useLobbyRoom,
  useLobbyExpiry,
  type CoopRole,
  type RoomSignalHandler,
} from "@/hooks/useRoom";
import {
  supabase,
  getRoomInfo,
  getRoomMemberIds,
  ensureRoomMembership,
  finishRoom,
  markRoomFinishedBeacon,
  leaveRoom,
  leaveRoomBeacon,
  upsertCoopTeamScore,
} from "@/lib/supabase";
import { assignCoopKeys } from "@/lib/gameLogic";
import { HOSTED_ROOM_SESSION_KEY, NICKNAME_STORAGE_KEY, resolveKeyAction } from "@/lib/constants";
import HpBar from "@/components/game/HpBar";
import ScoreBoard from "@/components/game/ScoreBoard";
import InputPanel from "@/components/game/InputPanel";
import GameOverScreen from "@/components/game/GameOverScreen";
import CountdownScreen from "@/components/game/CountdownScreen";
import ComboPopup from "@/components/game/ComboPopup";
import FeverResultPopup from "@/components/game/FeverResultPopup";
import JudgementPopup from "@/components/game/JudgementPopup";
import RoomLobby, { InviteLink } from "@/components/game/RoomLobby";
import RoomStatusScreen, {
  reasonFromRoomError,
  type RoomFailReason,
} from "@/components/game/RoomStatusScreen";
import { useLocale } from "@/providers/LocaleProvider";
import type { Ingredient } from "@/types";

// 카운트다운 종료 후 호스트의 첫 스냅샷을 기다리는 최대 시간
const HOST_START_TIMEOUT_MS = 10000;
const LOBBY_TTL_MS = 10 * 60 * 1000;

const INGREDIENT_LABEL_KEYS: Record<Ingredient, "pattyLabel" | "cheeseLabel" | "veggieLabel" | "sauceLabel" | "onionLabel" | "tomatoLabel"> = {
  patty: "pattyLabel",
  cheese: "cheeseLabel",
  veggie: "veggieLabel",
  sauce: "sauceLabel",
  onion: "onionLabel",
  tomato: "tomatoLabel",
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export default function CoopGamePage() {
  const params = useParams();
  const roomId = params.roomId as string;
  const router = useRouter();

  const { playerId, nickname, setNickname, saveNickname, initSession, isInitialized } = usePlayerStore();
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
    maxCombo,
    isFeverActive,
    feverIngredient,
    startGame: startLocalGame,
    forceGameOver,
    wrongFlashCount,
    resetGame,
  } = useGameStore();

  const { t } = useLocale();
  useDocumentClass("is-ingame");
  useGameHaptics();
  useGameSound();
  const [role, setRole] = useState<CoopRole | null>(null);
  const [assignedKeys, setAssignedKeys] = useState<string[]>([]);
  const [guestKeys, setGuestKeys] = useState<string[]>([]);
  const [joined, setJoined] = useState(false);
  const [isMember, setIsMember] = useState(false);
  const [failReason, setFailReason] = useState<RoomFailReason | null>(null);
  const expired = failReason !== null;
  const fail = useCallback((reason: RoomFailReason) => {
    setFailReason((prev) => prev ?? reason);
  }, []);
  const [countingDown, setCountingDown] = useState(false);
  const [countdownDone, setCountdownDone] = useState(false);
  const [peerLost, setPeerLost] = useState(false);
  const [partnerLeftNotice, setPartnerLeftNotice] = useState(false);
  // 파트너 담당 재료 키를 눌렀을 때 안내 (0 = 표시 안 함)
  const [wrongKeyFlash, setWrongKeyFlash] = useState(0);
  const wrongKeyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const roomCreatedAtRef = useRef(0);
  const [hostId, setHostId] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  // 다시 하기로 새 방 이동 중 (이전 방 정리 동작 생략 + 화면 깜빡임 방지)
  const [leaving, setLeaving] = useState(false);
  const leavingRef = useRef(false);
  const signalHandlerRef = useRef<RoomSignalHandler | undefined>(undefined);
  const [shaking, setShaking] = useState(false);
  const [nicknameInput, setNicknameInput] = useState("");
  const aliveRef = useRef(true);
  const finishedRef = useRef(false);
  const teamScoreSavedRef = useRef(false);
  const teamScoreSavingRef = useRef(false);
  const [teamScoreSaved, setTeamScoreSaved] = useState(false);
  const gameStatusRef = useRef(gameStatus);
  const roomStatusRef = useRef(roomStatus);
  const playerIdRef = useRef(playerId);
  const shakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    gameStatusRef.current = gameStatus;
  }, [gameStatus]);
  useEffect(() => {
    roomStatusRef.current = roomStatus;
  }, [roomStatus]);
  useEffect(() => {
    playerIdRef.current = playerId;
  }, [playerId]);

  useEffect(() => {
    return () => {
      if (shakeTimer.current) clearTimeout(shakeTimer.current);
      if (wrongKeyTimer.current) clearTimeout(wrongKeyTimer.current);
    };
  }, []);

  // 새 방 페이지는 항상 깨끗한 게임 상태에서 시작 (이전 판의 잔여 상태가 남아 있으면 초기화)
  useEffect(() => {
    if (useGameStore.getState().status !== "idle") useGameStore.getState().resetGame();
  }, []);

  useEffect(() => {
    initSession();
  }, [initSession]);

  // Initialize nickname input (saved value or current nickname)
  useEffect(() => {
    if (!isInitialized) return;
    const saved = localStorage.getItem(NICKNAME_STORAGE_KEY);
    setNicknameInput(saved ?? nickname);
  }, [isInitialized, nickname]);

  // Join room
  useEffect(() => {
    if (!isInitialized || !playerId || joined) return;
    setJoined(true);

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

        // Check if already in the room
        const { data } = await supabase
          .from("room_players")
          .select("player_id")
          .eq("room_id", roomId)
          .eq("player_id", playerId)
          .maybeSingle();

        if (!data) {
          // New player: if game is in progress, mark as expired
          if (room.status === "playing") {
            fail("in_progress");
            return;
          }
          await joinExisting(roomId, playerId, nickname);
        } else if (
          room.status === "playing" &&
          useRoomStore.getState().roomStatus !== "playing"
        ) {
          // Existing participant reconnecting mid-game (refresh, etc.) → mark as expired
          // Exception: roomStatus already 'playing' → host entered normally after starting from multi page
          fail("in_progress");
          return;
        }

        setIsMember(true);

        // 새로고침 직후 이전 페이지의 leave beacon이 늦게 도착해 내 행이 지워졌을 수 있음 → 한 번 더 확인
        if (room.status === "waiting") {
          setTimeout(() => {
            if (!aliveRef.current || roomStatusRef.current !== "waiting") return;
            ensureRoomMembership(roomId, playerId).catch(() => {});
          }, 1500);
        }
      } catch (error) {
        fail(reasonFromRoomError(error) ?? "not_found");
      }
    };
    join();
  }, [isInitialized, playerId, joined, roomId, nickname, joinExisting, fail]);

  // 게임 시작 시 역할/키 결정: 시작 시점의 참가자 2명(정렬된 player_id) 기준
  // - 작은 id = 호스트(시뮬레이션 담당) + 키 세트 1, 다른 쪽 = 게스트 + 키 세트 2
  // - 대기실 입장 시점이 아니라 시작 시점에 계산 → 멤버 변경으로 키가 겹치는 문제 방지
  useEffect(() => {
    if (roomStatus !== "playing" || !playerId || expired || role) return;
    let cancelled = false;

    const resolveRole = async () => {
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          const ids = await getRoomMemberIds(roomId);
          if (cancelled) return;
          if (ids.length === 2 && ids.includes(playerId)) {
            const [hostKeys, partnerKeys] = assignCoopKeys(roomId);
            const amHost = ids[0] === playerId;
            setRole(amHost ? "host" : "guest");
            setAssignedKeys(amHost ? hostKeys : partnerKeys);
            setGuestKeys(partnerKeys);
            return;
          }
        } catch {
          // retry
        }
        await sleep(500);
        if (cancelled) return;
      }
      finishRoom(roomId).catch(() => {});
      fail("start_failed");
    };

    resolveRole();
    return () => {
      cancelled = true;
    };
  }, [roomStatus, playerId, expired, role, roomId, fail]);

  const handlePeerLost = useCallback(() => {
    setPeerLost(true);
    useGameStore.getState().forceGameOver();
    if (!finishedRef.current) {
      finishedRef.current = true;
      finishRoom(roomId).catch(() => {});
    }
  }, [roomId]);

  const handleSnapshotBeforeRole = useCallback(() => {
    // 호스트가 이미 시작함 → 대기실 폴링을 기다리지 않고 바로 시작 처리
    if (useRoomStore.getState().roomStatus === "waiting") setRoomStatus("playing");
  }, [setRoomStatus]);

  const { dispatch, sendSignal } = useCoopRoom({
    roomId,
    playerId: playerId ?? "",
    role,
    guestKeys,
    onPeerLost: handlePeerLost,
    onSnapshotBeforeRole: handleSnapshotBeforeRole,
    onSignal: (event, payload) => signalHandlerRef.current?.(event, payload),
  });
  const navigateToRoom = useCallback(
    (nextRoomId: string) => {
      leavingRef.current = true;
      setLeaving(true);
      resetGame();
      resetRoom();
      router.push(`/game/coop/${nextRoomId}`);
    },
    [resetGame, resetRoom, router],
  );
  const partnerId = players.find((p) => p.playerId !== playerId)?.playerId ?? null;
  const rematch = useRematch({
    mode: "coop",
    playerId,
    partnerId,
    sendSignal,
    navigateToRoom,
  });
  useEffect(() => {
    signalHandlerRef.current = rematch.handleSignal;
  }, [rematch.handleSignal]);

  const { notifyStarted, notifyHostLeft } = useLobbyRoom(roomId, {
    onHostLeft: () => fail("host_left"),
  });
  // 게스트는 시뮬레이션하지 않음 (호스트 스냅샷만 렌더)
  useGameLoop(role === "host");

  useLobbyExpiry(
    roomId,
    playerId,
    isMember && roomStatus === "waiting" && !expired,
    () => fail("expired"),
  );

  const handleCountdownComplete = useCallback(() => {
    setCountingDown(false);
    setCountdownDone(true);
  }, []);

  // Game start → countdown
  useEffect(() => {
    if (roomStatus === "playing" && gameStatus === "idle" && !countdownDone && !expired) {
      setCountingDown(true);
    }
  }, [roomStatus, gameStatus, countdownDone, expired]);

  // 카운트다운 종료 → 호스트만 로컬 게임 시작 (게스트는 첫 스냅샷 수신 시 playing으로 전환)
  // roomStatus/leaving 조건 필수: "다시 하기"로 이동하며 store를 초기화하는 순간
  // 이전 판 페이지(countdownDone=true)가 이 effect로 새 게임을 몰래 시작해 버리는 문제 방지
  useEffect(() => {
    if (leavingRef.current || roomStatus !== "playing") return;
    if (countdownDone && role === "host" && gameStatus === "idle") {
      startLocalGame("coop");
    }
  }, [countdownDone, role, gameStatus, roomStatus, startLocalGame]);

  // 카운트다운 후에도 게임이 시작되지 않으면(호스트 이탈 등) 종료 처리
  useEffect(() => {
    if (!countdownDone || gameStatus !== "idle") return;
    const timer = setTimeout(() => {
      if (useGameStore.getState().status !== "idle") return;
      finishRoom(roomId).catch(() => {});
      fail("start_failed");
    }, HOST_START_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [countdownDone, gameStatus, roomId, fail]);

  // On game over, mark room as finished (prevent link reuse)
  useEffect(() => {
    if (gameStatus === "gameover" && !finishedRef.current) {
      finishedRef.current = true;
      finishRoom(roomId).catch(() => {});
    }
  }, [gameStatus, roomId]);

  // Co-op leaderboard: persist one team entry (nickname1 | nickname2) per pair.
  // 호스트 권한 모델이므로 두 클라이언트의 점수가 같음 — 한쪽 저장 실패 대비로 둘 다 저장(GREATEST)
  useEffect(() => {
    if (gameStatus !== "gameover" || teamScoreSavedRef.current || teamScoreSavingRef.current) return;
    // 0점 팀 기록은 저장하지 않음 (싱글/대전과 동일)
    if (score <= 0) return;

    teamScoreSavingRef.current = true;

    const getTeamPlayerIds = async (): Promise<string[]> => {
      const fromStore = Array.from(
        new Set(
          players
            .map((p) => p.playerId)
            .filter((id): id is string => Boolean(id)),
        ),
      );
      if (fromStore.length >= 2) return fromStore.sort();
      return getRoomMemberIds(roomId);
    };

    const persistTeamScore = async () => {
      try {
        for (let attempt = 1; attempt <= 5; attempt++) {
          try {
            const playerIds = await getTeamPlayerIds();
            if (playerIds.length < 2) {
              throw new Error("not enough players to persist coop team score");
            }

            const [idA, idB] = playerIds;
            await upsertCoopTeamScore(roomId, idA, idB, score, maxCombo);
            teamScoreSavedRef.current = true;
            setTeamScoreSaved(true);
            return;
          } catch (error) {
            if (attempt === 5) throw error;
            await sleep(300 * attempt);
          }
        }
      } catch (error) {
        console.error("[coop] failed to persist team score after retries", {
          roomId,
          score,
          maxCombo,
          error,
        });
      } finally {
        teamScoreSavingRef.current = false;
      }
    };

    persistTeamScore();
  }, [gameStatus, maxCombo, players, roomId, score]);

  // 게임 중 방 종료 여부 폴링 (상대 이탈 감지 보조 — 대기실 채널의 postgres_changes 누락 대비)
  useEffect(() => {
    if (roomStatus !== "playing" || gameStatus === "gameover") return;
    const poll = setInterval(async () => {
      const room = await getRoomInfo(roomId);
      if (room?.status === "finished") setRoomStatus("finished");
    }, 3000);
    return () => clearInterval(poll);
  }, [roomStatus, gameStatus, roomId, setRoomStatus]);

  // Leaving mid-game (tab close) → mark room as finished
  useEffect(() => {
    const markFinished = () => {
      if (gameStatusRef.current === "playing" && !finishedRef.current) {
        finishedRef.current = true;
        finishRoom(roomId).catch(() => {});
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

  // Leaving lobby before game start (tab close) → remove my seat row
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
  // (StrictMode의 가짜 언마운트에서는 실행되지 않음 → 마운트 중 상태가 초기화되는 문제 방지)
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
      finishRoom(roomId).catch(() => {});
      markRoomFinishedBeacon(roomId);
    }
    // 미처리 시 다음 게임이 이전 게임의 상태(HP, 주문 등)로 시작되는 버그 방지
    resetGame();
    resetRoom();
  });

  // Room finished before game starts → show reason screen
  useEffect(() => {
    if (roomStatus !== "finished" || gameStatus !== "idle" || countingDown) return;
    if (countdownDone) {
      fail("start_failed");
      return;
    }
    // 대기실에서 종료: 10분 전이면 방장 이탈(broadcast 유실 대비), 아니면 만료
    const age = Date.now() - roomCreatedAtRef.current;
    fail(roomCreatedAtRef.current > 0 && age < LOBBY_TTL_MS - 5000 ? "host_left" : "expired");
  }, [roomStatus, gameStatus, countingDown, countdownDone, fail]);

  // Partner left mid-game and room finished → force game over + notice
  // 게스트는 호스트의 정상 게임오버 스냅샷이 조금 늦게 올 수 있어 잠시 기다린 뒤 판단
  useEffect(() => {
    if (roomStatus !== "finished" || gameStatus !== "playing") return;
    const end = () => {
      if (useGameStore.getState().status !== "playing") return;
      setPartnerLeftNotice(true);
      forceGameOver();
    };
    if (role === "host") {
      end();
      return;
    }
    const timer = setTimeout(end, 1500);
    return () => clearTimeout(timer);
  }, [roomStatus, gameStatus, role, forceGameOver]);

  // Wrong submission → screen shake
  useEffect(() => {
    if (wrongFlashCount === 0) return;
    if (shakeTimer.current) clearTimeout(shakeTimer.current);
    setShaking(true);
    shakeTimer.current = setTimeout(() => setShaking(false), 420);
  }, [wrongFlashCount]);

  // Keyboard input → dispatch (host: simulate / guest: send to host)
  useEffect(() => {
    if (gameStatus !== "playing" || assignedKeys.length === 0) return;

    const handleKey = (e: KeyboardEvent) => {
      if (e.repeat) return;

      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;

      const action = resolveKeyAction(e);
      if (!action) return;

      const allowedDuringFever =
        isFeverActive && (action === "submit" || action === feverIngredient);
      if (!allowedDuringFever && action !== "pass" && !assignedKeys.includes(action)) {
        if (action !== "cancel") {
          setWrongKeyFlash((n) => n + 1);
          if (wrongKeyTimer.current) clearTimeout(wrongKeyTimer.current);
          wrongKeyTimer.current = setTimeout(() => setWrongKeyFlash(0), 1200);
        }
        return;
      }

      e.preventDefault();
      dispatch(action);
    };

    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [gameStatus, assignedKeys, isFeverActive, feverIngredient, dispatch]);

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

  const handleExit = () => {
    if (gameStatus === "playing" && !window.confirm(t.exitConfirmCoop)) return;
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

  // Lobby screen
  if (roomStatus === "waiting") {
    if (!isMember) {
      return (
        <div className="multi-hub">
          <div className="room-lobby">
            <p className="room-lobby__title">{t.coopLobby}</p>
            <p className="room-lobby__desc">{t.joiningRoom}</p>
          </div>
        </div>
      );
    }
    const amHost = Boolean(hostId && hostId === playerId);
    const inviteUrl = typeof window !== "undefined" ? `${window.location.origin}/game/coop/${roomId}` : "";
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
        title={t.coopLobby}
        hostId={hostId}
        invite={amHost ? <InviteLink url={inviteUrl} copyState={copyState} onCopy={copyInvite} /> : null}
        notice={amHost ? t.keepLobbyOpenNotice : null}
        ruleHint={t.coopRuleHint}
        players={players}
        playerId={playerId}
        myNickname={nicknameInput.trim() || nickname}
        nickname={{ value: nicknameInput, onChange: setNicknameInput, inputId: "coop-nickname" }}
        onReady={handleReady}
        onUnready={() => playerId && setReady(roomId, playerId, false).catch(() => {})}
        onStart={handleStart}
        onCancel={handleCancel}
      />
    );
  }

  const waitingForHost = countdownDone && gameStatus === "idle";
  const myIngredientLabels = assignedKeys
    .filter((k): k is Ingredient => k in INGREDIENT_LABEL_KEYS)
    .map((k) => t[INGREDIENT_LABEL_KEYS[k]]);

  return (
    <div className={`ingame${shaking ? " ingame--shake" : ""}`}>
      {countingDown && <CountdownScreen onComplete={handleCountdownComplete} />}
      {waitingForHost && (
        <div className="countdown-overlay countdown-overlay--delayed">
          <span className="countdown-number countdown-number--message">
            {t.waitingForHost}
          </span>
        </div>
      )}
      {gameStatus !== "gameover" && <JudgementPopup />}
      <ComboPopup />
      <FeverResultPopup />
      {gameStatus !== "gameover" && (
        <button className="ingame__exit-btn" onClick={handleExit}>
          {t.exitGame}
        </button>
      )}
      <div className="top-display">
        <HpBar hp={hp} />
        <ScoreBoard score={score} />
      </div>
      {myIngredientLabels.length > 0 && (
        <p
          key={wrongKeyFlash}
          className={`coop-keys-hint${wrongKeyFlash > 0 ? " coop-keys-hint--warn" : ""}`}
        >
          {wrongKeyFlash > 0 ? t.notMyIngredient : `${t.myIngredients}: ${myIngredientLabels.join(" · ")}`}
        </p>
      )}
      <InputPanel allowedActions={assignedKeys} dispatch={dispatch} />
      {gameStatus === "gameover" && (
        <GameOverScreen
          coopTeamSaved={teamScoreSaved}
          notice={
            peerLost ? t.partnerDisconnected : partnerLeftNotice ? t.partnerLeft : undefined
          }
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
