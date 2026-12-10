'use client';

import { useEffect } from 'react';
import { useGameStore } from '@/stores/gameStore';
import { haptic } from '@/lib/haptics';

// 피버 종료 임박 알림 기준 (남은 초)
export const FEVER_WARN_SECONDS = 2;

// 게임 이벤트(완성/오답/시간초과/피버/게임오버/공격받음)에 맞춰 진동
// 재료 쌓기 진동은 입력한 사람에게만 주기 위해 입력 지점(InputPanel/키보드)에서 직접 호출
export function useGameHaptics() {
  useEffect(() => {
    let feverWarned = false;
    return useGameStore.subscribe((s, prev) => {
      if (s.status === 'gameover' && prev.status === 'playing') {
        haptic('gameOver');
        return;
      }
      if (s.status !== 'playing') return;

      if (s.submitSeq !== prev.submitSeq) {
        if (s.submitFlash === 'wrong') haptic('fail');
        else if (s.submitFlash === 'correct') {
          if (s.lastWasFeverClear) haptic('feverClear');
          else if (s.lastComboOnSubmit >= 1) haptic('combo');
          else haptic('clear');
        }
      }

      if (s.timeoutFlashCount > prev.timeoutFlashCount) haptic('timeout');
      // 피버를 완성하지 못하고 시간이 끝남
      if (s.feverResultSeq > prev.feverResultSeq && s.lastFeverResultCount === 0) haptic('timeout');
      if (s.attackReceivedFlashCount > prev.attackReceivedFlashCount) haptic('attacked');

      if (s.isFeverActive && !prev.isFeverActive) {
        feverWarned = false;
        haptic('feverStart');
      }

      // 피버 종료 임박 + 쌓아 둔 재료가 있으면 한 번 알림
      const active = s.orders[0];
      if (s.isFeverActive && active?.type === 'fever' && !feverWarned && s.currentBurger.length > 0) {
        const remaining = active.timeLimit - active.elapsed;
        if (remaining <= FEVER_WARN_SECONDS) {
          feverWarned = true;
          haptic('feverWarn');
        }
      }
    });
  }, []);
}
