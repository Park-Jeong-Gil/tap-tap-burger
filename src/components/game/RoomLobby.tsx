"use client";

import { useState, type ReactNode } from "react";
import type { RoomPlayer } from "@/types";
import { useLocale } from "@/providers/LocaleProvider";

interface RoomLobbyProps {
  title: string;
  ruleHint?: string;
  players: RoomPlayer[];
  playerId: string | null;
  myNickname: string; // 목록 조회가 늦을 때 본인 항목이 빠져 보이지 않도록
  hostId?: string | null; // 방장 (방장만 시작 가능). 없으면(예전 방) 누구나 시작
  invite?: ReactNode; // 방장 대기실: 초대 링크 영역
  notice?: string | null; // 상단 안내 (예: 대기 시간 안내)
  nickname?: {
    value: string;
    onChange: (value: string) => void;
    inputId: string;
  };
  onReady: () => void;
  onUnready: () => void;
  onStart: () => void;
  onCancel: () => void;
}

// 대기실 화면 — 방장(/game/multi)과 게스트(/game/{mode}/[roomId])가 같은 UI를 사용
export default function RoomLobby({
  title,
  ruleHint,
  players: rawPlayers,
  playerId,
  myNickname,
  hostId,
  invite,
  notice,
  nickname,
  onReady,
  onUnready,
  onStart,
  onCancel,
}: RoomLobbyProps) {
  const { t } = useLocale();
  // 폴링 응답이 참가 직전 시점이면 본인이 빠져 있을 수 있음 → 본인 항목 보정
  const players =
    playerId && !rawPlayers.some((p) => p.playerId === playerId)
      ? [...rawPlayers, { playerId, nickname: myNickname, ready: false }]
      : rawPlayers;
  const partnerLeft = usePartnerLeft(players, playerId);

  const allReady = players.length >= 2 && players.every((p) => p.ready);
  const myReady = players.find((p) => p.playerId === playerId)?.ready ?? false;
  const canReady = !nickname || nickname.value.trim().length > 0;
  const canStart = !hostId || hostId === playerId;

  return (
    <div className="multi-hub">
      <div className="room-lobby">
        <p className="room-lobby__title">{title}</p>

        {invite}
        {notice && <p className="room-lobby__notice">{notice}</p>}

        <div className="room-lobby__players">
          <p className="room-lobby__players-title">{t.players}</p>
          {players.map((p) => (
            <div
              key={p.playerId}
              className={`room-lobby__player${p.ready ? " room-lobby__player--ready" : ""}`}
            >
              <span>
                {p.playerId === hostId && <span className="room-lobby__host-badge">{t.hostBadge}</span>}
                {p.nickname} {p.playerId === playerId ? t.me : ""}
              </span>
              <span>{p.ready ? t.readyMark : t.waiting}</span>
            </div>
          ))}
          {players.length < 2 && (
            <p className="room-lobby__hint">
              {partnerLeft ? t.lobbyPartnerLeft : t.waitingForOpponent}
            </p>
          )}
        </div>

        {ruleHint && <p className="room-lobby__rules">{ruleHint}</p>}

        {!myReady && (
          <>
            {nickname && (
              <div className="main-nickname" style={{ width: "100%" }}>
                <label className="main-nickname__label" htmlFor={nickname.inputId}>
                  {t.nickname}
                </label>
                <input
                  id={nickname.inputId}
                  className="input"
                  value={nickname.value}
                  onChange={(e) => nickname.onChange(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && canReady && onReady()}
                  placeholder={t.nicknamePlaceholder}
                  maxLength={12}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  enterKeyHint="done"
                />
              </div>
            )}
            <button className="btn btn--primary" onClick={onReady} disabled={!canReady}>
              {t.ready}
            </button>
          </>
        )}

        {myReady && (
          <>
            <button className="btn btn--primary" onClick={onStart} disabled={!allReady || !canStart}>
              {players.length < 2
                ? t.waitingForAllPlayers
                : !allReady
                  ? t.waitingForOpponentReady
                  : canStart
                    ? t.startGame
                    : t.waitingForHostStart}
            </button>
            <button className="room-lobby__unready" onClick={onUnready}>
              {t.unready}
            </button>
          </>
        )}
      </div>

      <button className="btn btn--ghost" onClick={onCancel}>
        {t.cancel}
      </button>
    </div>
  );
}

// 함께 있던 상대가 목록에서 사라졌는지 (새 상대가 들어오면 해제)
function usePartnerLeft(players: RoomPlayer[], playerId: string | null) {
  const [hadPartner, setHadPartner] = useState(false);
  const hasPartner = players.some((p) => p.playerId !== playerId);
  // 렌더 중 파생 상태 갱신 (조건부라 무한 루프 없음)
  if (hasPartner && !hadPartner) setHadPartner(true);
  return hadPartner && !hasPartner;
}

// ─── 방장 대기실 초대 링크 ─────────────────────────
export function InviteLink({
  url,
  copyState,
  onCopy,
}: {
  url: string;
  copyState: "idle" | "copied" | "failed";
  onCopy: () => void;
}) {
  const { t } = useLocale();
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  const handleShare = async () => {
    try {
      await navigator.share({ title: t.shareTitle, text: t.shareText, url });
    } catch {
      // 사용자가 공유 시트를 닫은 경우 등 — 무시
    }
  };

  return (
    <div className="room-lobby__invite">
      <label className="room-lobby__invite-label" htmlFor="invite-url">
        {t.inviteLink}
      </label>
      <div className="room-lobby__invite-row">
        <input
          id="invite-url"
          className="input room-lobby__invite-input"
          value={url}
          readOnly
          onFocus={(e) => e.currentTarget.select()}
        />
        <button className="btn btn--secondary room-lobby__invite-btn" onClick={onCopy}>
          {copyState === "copied" ? t.copied : t.copyLink}
        </button>
        {canShare && (
          <button className="btn btn--secondary room-lobby__invite-btn" onClick={handleShare}>
            {t.shareLink}
          </button>
        )}
      </div>
      {copyState === "copied" && <p className="room-lobby__invite-status">{t.linkCopied}</p>}
      {copyState === "failed" && (
        <p className="room-lobby__invite-status room-lobby__invite-status--error">
          {t.copyFailed}
        </p>
      )}
    </div>
  );
}
