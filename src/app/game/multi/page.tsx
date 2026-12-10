"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { usePlayerStore } from "@/stores/playerStore";
import { useRoomStore } from "@/stores/roomStore";
import { useLobbyRoom, useLobbyExpiry } from "@/hooks/useRoom";
import { useRealUnmount } from "@/hooks/useRealUnmount";
import {
  getRoomInfo,
  getRoomPlayers,
  joinRoom,
  ensureRoomMembership,
  leaveRoom,
  leaveRoomBeacon,
  finishRoom,
} from "@/lib/supabase";
import RoomLobby, { InviteLink } from "@/components/game/RoomLobby";
import { ACTIVE_ROOM_STORAGE_KEY } from "@/lib/constants";
import type { GameMode } from "@/types";
import { useLocale } from "@/providers/LocaleProvider";

const noopSubscribe = () => () => {};

export default function MultiHubPage() {
  const router = useRouter();
  const { playerId, nickname, initSession, isInitialized } = usePlayerStore();
  const {
    roomId,
    mode,
    isHost,
    players,
    roomStatus,
    createAndJoin,
    setReady,
    startGame,
    setRoomStatus,
    reset,
    restoreHostRoom,
  } = useRoomStore();
  const { t } = useLocale();
  const [creating, setCreating] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  // 새로고침 복원 중에는 모드 선택 화면이 깜빡이지 않도록 로딩 표시
  const hasSavedRoom = useSyncExternalStore(
    noopSubscribe,
    () => localStorage.getItem(ACTIVE_ROOM_STORAGE_KEY) !== null,
    () => false,
  );
  const [restoreDone, setRestoreDone] = useState(false);
  const [selectedMode, setSelectedMode] = useState<GameMode | null>(null);
  const roomStatusRef = useRef(roomStatus);
  const roomIdRef = useRef(roomId);
  const playerIdRef = useRef(playerId);
  const aliveRef = useRef(true);

  useEffect(() => {
    roomStatusRef.current = roomStatus;
    roomIdRef.current = roomId;
    playerIdRef.current = playerId;
  }, [roomStatus, roomId, playerId]);

  useEffect(() => {
    initSession();
  }, [initSession]);

  // Restore on refresh: if there's an active room in localStorage, restore state from DB
  useEffect(() => {
    if (!isInitialized || !playerId || roomId) return;
    const saved = localStorage.getItem(ACTIVE_ROOM_STORAGE_KEY);
    if (!saved) return;
    const restore = async () => {
      let parsed: { roomId: string; mode: GameMode };
      try {
        parsed = JSON.parse(saved) as { roomId: string; mode: GameMode };
      } catch {
        localStorage.removeItem(ACTIVE_ROOM_STORAGE_KEY);
        return;
      }
      const { roomId: savedRoomId, mode } = parsed;
      const room = await getRoomInfo(savedRoomId);
      if (!room || room.status !== "waiting") {
        localStorage.removeItem(ACTIVE_ROOM_STORAGE_KEY);
        return;
      }
      // 새로고침 시 pagehide의 leave beacon이 내 참가 행을 지웠으므로 다시 참가
      // (이미 참가 중이면 RPC가 already_joined 반환)
      try {
        await joinRoom(savedRoomId, playerId);
      } catch {
        localStorage.removeItem(ACTIVE_ROOM_STORAGE_KEY);
        return;
      }
      const roomPlayers = await getRoomPlayers(savedRoomId);
      restoreHostRoom(savedRoomId, mode, roomPlayers);
      setSelectedMode(mode);

      // leave beacon이 재참가보다 늦게 도착한 경우 대비 → 한 번 더 확인
      setTimeout(() => {
        if (!aliveRef.current || roomStatusRef.current !== "waiting") return;
        ensureRoomMembership(savedRoomId, playerId).catch(() => {});
      }, 1500);
    };
    restore().finally(() => setRestoreDone(true));
  }, [isInitialized, playerId, roomId, restoreHostRoom]);

  // Host starts game → navigate to game page
  useEffect(() => {
    if (roomStatus === "playing" && roomId && selectedMode) {
      router.push(`/game/${selectedMode}/${roomId}`);
    }
  }, [roomStatus, roomId, selectedMode, router]);

  // Realtime lobby sync
  const { notifyStarted, notifyHostLeft } = useLobbyRoom(roomId ?? "");

  // 대기실 만료 (서버 created_at 기준)
  useLobbyExpiry(roomId ?? "", playerId, Boolean(roomId) && roomStatus === "waiting", () =>
    setRoomStatus("finished"),
  );

  // Also sync room status immediately when navigating back to lobby
  useEffect(() => {
    if (!roomId) return;
    const syncRoomStatus = async () => {
      const room = await getRoomInfo(roomId);
      if (!room || room.status === "finished") {
        setRoomStatus("finished");
      }
    };
    syncRoomStatus();
  }, [roomId, setRoomStatus]);

  useEffect(() => {
    if (!roomId || !playerId) return;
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

  // 실제 언마운트(SPA 이동) 시 대기실 이탈 (StrictMode 가짜 언마운트에서는 실행 안 함)
  useRealUnmount(() => {
    aliveRef.current = false;
    const rid = roomIdRef.current;
    const pid = playerIdRef.current;
    if (rid && pid && roomStatusRef.current === "waiting") {
      leaveRoom(rid, pid).catch(() => {});
      leaveRoomBeacon(rid, pid);
    }
  });

  const handleCreate = async (mode: GameMode) => {
    if (!playerId || !isInitialized) return;
    setCreating(true);
    try {
      const newRoomId = await createAndJoin(mode, playerId, nickname);
      setSelectedMode(mode);
      // 자동 복사 시도 (iOS Safari 등은 비동기 작업 뒤 복사를 막을 수 있음 → 실패 시 안내 + 링크 직접 노출)
      await copyInviteLink(`${window.location.origin}/game/${mode}/${newRoomId}`);
    } finally {
      setCreating(false);
    }
  };

  async function copyInviteLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  const handleReady = async () => {
    if (!roomId || !playerId) return;
    await setReady(roomId, playerId);
  };

  const handleStart = async () => {
    if (!roomId || !playerId) return;
    try {
      await startGame(roomId, playerId);
      notifyStarted();
    } catch (error) {
      const code = (error as Error & { code?: string }).code ?? (error as Error).message;
      if (code === "expired") {
        setRoomStatus("finished");
      } else if (code === "not_waiting") {
        setRoomStatus("playing");
      }
    }
  };


  // When joining as a participant (roomId comes from URL)
  // → handled directly in /game/coop/[roomId] or /game/versus/[roomId]

  if (roomId && roomStatus === "finished") {
    return (
      <div className="multi-hub">
        <div className="room-lobby">
          <p className="room-lobby__title">{t.gameExpired}</p>
          <p
            style={{
              fontFamily: "Mulmaru",
              fontSize: "0.85em",
              color: "#9B7060",
              textAlign: "center",
            }}
          >
            {t.gameExpiredDesc}
          </p>
        </div>
        <button
          className="btn btn--ghost"
          onClick={() => {
            reset();
          }}
        >
          {t.ok}
        </button>
      </div>
    );
  }

  if (roomId) {
    const displayMode = selectedMode ?? mode;
    const lobbyTitle =
      displayMode === "coop"
        ? t.coopLobby
        : displayMode === "versus"
          ? t.versusLobby
          : t.multiLobby;
    const inviteUrl =
      typeof window !== "undefined" && displayMode
        ? `${window.location.origin}/game/${displayMode}/${roomId}`
        : "";

    // 방장이 대기실을 나가면 방을 종료하고 게스트에게 알림 (게스트가 10분간 방치되지 않도록)
    const handleCancel = async () => {
      if (roomId && playerId && roomStatus === "waiting") {
        notifyHostLeft();
        await Promise.all([
          leaveRoom(roomId, playerId).catch(() => {}),
          finishRoom(roomId).catch(() => {}),
        ]);
      }
      reset();
      router.push("/");
    };

    return (
      <RoomLobby
        title={lobbyTitle}
        ruleHint={displayMode === "coop" ? t.coopRuleHint : t.versusRuleHint}
        players={players}
        playerId={playerId}
        invite={
          inviteUrl ? (
            <InviteLink
              url={inviteUrl}
              copyState={copyState}
              onCopy={() => copyInviteLink(inviteUrl)}
            />
          ) : null
        }
        notice={isHost ? t.keepLobbyOpenNotice : null}
        myNickname={nickname}
        hostId={isHost ? playerId : null}
        onReady={handleReady}
        onUnready={() => playerId && setReady(roomId, playerId, false).catch(() => {})}
        onStart={handleStart}
        onCancel={handleCancel}
      />
    );
  }

  if (hasSavedRoom && !restoreDone) {
    return (
      <div className="multi-hub">
        <div className="room-lobby">
          <p className="room-lobby__desc">{t.joiningRoom}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="multi-hub">
      <h2 className="multi-hub__title">{t.multiGame}</h2>

      <div className="multi-hub__modes">
        <button
          className="btn btn--primary"
          onClick={() => handleCreate("coop")}
          disabled={creating || !isInitialized}
        >
          {t.coopMode}
        </button>
        <button
          className="btn btn--secondary"
          onClick={() => handleCreate("versus")}
          disabled={creating || !isInitialized}
        >
          {t.versusMode}
        </button>
      </div>

      <button className="btn btn--ghost" onClick={() => router.push("/")}>
        {t.back}
      </button>
    </div>
  );
}
