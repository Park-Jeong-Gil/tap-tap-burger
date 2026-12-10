'use client';

import { useCallback, useRef, useState } from 'react';
import { createRoom } from '@/lib/supabase';
import type { RoomSignalEvent } from '@/hooks/useRoom';
import { HOSTED_ROOM_SESSION_KEY } from '@/lib/constants';

const INTENT_SETTLE_MS = 400; // 동시에 눌렀는지 확인하는 대기 시간
const INVITE_WAIT_MS = 4000; // 상대가 방을 만들어 주기를 기다리는 최대 시간

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

interface UseRematchParams {
  mode: 'coop' | 'versus';
  playerId: string | null;
  partnerId: string | null;
  sendSignal: (event: RoomSignalEvent, payload: Record<string, unknown>) => void;
  // 새 방으로 이동 (페이지가 store 정리 + 라우팅 처리)
  navigateToRoom: (roomId: string) => void;
}

/**
 * 게임 종료 후 "다시 하기" — 새 방을 만들고 상대를 그 방으로 초대한다.
 *
 * - 먼저 누른 쪽이 방을 만들고(= 새 방의 방장) 기존 방 채널로 초대를 보낸다.
 * - 초대를 받은 쪽은 "다시 하기 수락"을 누르면 그 방으로 이동한다.
 * - 거의 동시에 둘 다 누르면 player_id가 작은 쪽만 방을 만들고, 다른 쪽은 초대를 기다린다.
 * - 상대가 이미 나갔다면 새 방 대기실의 초대 링크로 다시 초대할 수 있다.
 */
export function useRematch({ mode, playerId, partnerId, sendSignal, navigateToRoom }: UseRematchParams) {
  const [partnerWants, setPartnerWants] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pressedRef = useRef(false);
  const partnerIntentRef = useRef(false);
  const inviteRef = useRef<string | null>(null);
  const navigatedRef = useRef(false);

  const go = useCallback(
    (roomId: string) => {
      if (navigatedRef.current) return;
      navigatedRef.current = true;
      navigateToRoom(roomId);
    },
    [navigateToRoom],
  );

  const handleSignal = useCallback(
    (event: RoomSignalEvent, payload: Record<string, unknown>) => {
      if (!playerId || payload.from === playerId) return;
      if (partnerId && payload.from !== partnerId) return; // 다른 사람이 보낸 신호 무시

      if (event === 'rematch_intent') {
        partnerIntentRef.current = true;
        setPartnerWants(true);
      } else if (event === 'rematch_invite' && typeof payload.roomId === 'string') {
        inviteRef.current = payload.roomId;
        setPartnerWants(true);
        if (pressedRef.current) go(payload.roomId);
      }
    },
    [playerId, partnerId, go],
  );

  const request = useCallback(async () => {
    if (!playerId || pressedRef.current) return;
    pressedRef.current = true;
    setBusy(true);
    setFailed(false);

    if (inviteRef.current) {
      go(inviteRef.current);
      return;
    }

    sendSignal('rematch_intent', { from: playerId });
    await sleep(INTENT_SETTLE_MS);
    if (inviteRef.current) {
      go(inviteRef.current);
      return;
    }

    // 동시에 누른 경우: id가 작은 쪽이 방을 만든다
    if (partnerIntentRef.current && partnerId && partnerId < playerId) {
      const waitUntil = Date.now() + INVITE_WAIT_MS;
      while (Date.now() < waitUntil) {
        if (inviteRef.current) {
          go(inviteRef.current);
          return;
        }
        await sleep(100);
      }
    }

    try {
      const room = await createRoom(mode, playerId);
      sessionStorage.setItem(HOSTED_ROOM_SESSION_KEY, room.id);
      sendSignal('rematch_invite', { from: playerId, roomId: room.id });
      go(room.id);
    } catch {
      pressedRef.current = false;
      setBusy(false);
      setFailed(true);
    }
  }, [mode, playerId, partnerId, sendSignal, go]);

  return { request, handleSignal, partnerWants, busy, failed };
}
