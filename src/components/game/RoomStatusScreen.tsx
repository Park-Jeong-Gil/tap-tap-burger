"use client";

import { useRouter } from "next/navigation";
import { useLocale } from "@/providers/LocaleProvider";

// 방 입장/진행 실패 사유 — 사유별로 다른 안내를 보여준다
export type RoomFailReason =
  | "expired" // 10분 대기 시간 초과
  | "full" // 이미 2명
  | "in_progress" // 이미 시작된 게임 (중간 참여/새로고침)
  | "not_found"
  | "finished" // 이미 끝난 게임
  | "host_left" // 방장이 대기실을 나감
  | "start_failed"; // 시작 직후 파트너 연결 실패

export default function RoomStatusScreen({ reason }: { reason: RoomFailReason }) {
  const { t } = useLocale();
  const router = useRouter();

  const copy: Record<RoomFailReason, { title: string; desc: string }> = {
    expired: { title: t.linkExpired, desc: t.roomExpiredDesc },
    full: { title: t.roomFullTitle, desc: t.roomFullDesc },
    in_progress: { title: t.roomInProgressTitle, desc: t.roomInProgressDesc },
    not_found: { title: t.roomNotFoundTitle, desc: t.roomNotFoundDesc },
    finished: { title: t.gameExpired, desc: t.gameExpiredDesc },
    host_left: { title: t.hostLeftTitle, desc: t.hostLeftDesc },
    start_failed: { title: t.startFailedTitle, desc: t.startFailedDesc },
  };
  const { title, desc } = copy[reason];

  return (
    <div className="multi-hub">
      <div className="room-lobby">
        <p className="room-lobby__title">{title}</p>
        <p className="room-lobby__desc">{desc}</p>
      </div>
      <button className="btn btn--ghost" onClick={() => router.push("/")}>
        {t.backToMain}
      </button>
    </div>
  );
}

// joinRoom/startRoom RPC 에러 코드 → 실패 사유
export function reasonFromRoomError(error: unknown): RoomFailReason | null {
  const code = (error as Error & { code?: string })?.code ?? (error as Error)?.message;
  switch (code) {
    case "expired":
      return "expired";
    case "room_full":
      return "full";
    case "not_waiting":
      return "in_progress";
    case "not_found":
      return "not_found";
    default:
      return null;
  }
}
