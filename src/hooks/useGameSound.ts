'use client';

import { useEffect } from 'react';
import { useGameStore, type GameState } from '@/stores/gameStore';
import { bgm, sfx } from '@/lib/sound';
import { FEVER_WARN_SECONDS } from '@/hooks/useGameHaptics';

// 게임 상태 변화에 맞춰 효과음/배경음 재생
// - 재료 쌓기/비우기/패스도 상태 변화로 감지 → 터치·키보드·협동 파트너 입력 모두 소리가 남
export function useGameSound() {
  useEffect(() => {
    let feverWarned = false;

    const syncBgm = (s: GameState) => {
      if (s.status === 'playing') bgm.play(s.isFeverActive ? 'fever' : 'main');
      else bgm.stop();
    };
    const syncIntensity = (s: GameState) => {
      // 대전은 시간 기준, 싱글/협동은 완성 수 기준으로 난이도가 오르므로 같은 기준으로 템포 상승
      bgm.setIntensity(s.mode === 'versus' ? s.playTime / 180 : s.clearedCount / 40);
    };

    syncIntensity(useGameStore.getState());
    syncBgm(useGameStore.getState());

    const unsub = useGameStore.subscribe((s, prev) => {
      if (s.status !== prev.status || s.isFeverActive !== prev.isFeverActive) syncBgm(s);

      if (s.status === 'gameover' && prev.status === 'playing') {
        sfx('gameOver');
        return;
      }
      if (s.status !== 'playing') return;

      if (s.clearedCount !== prev.clearedCount || Math.floor(s.playTime) !== Math.floor(prev.playTime)) {
        syncIntensity(s);
      }

      const submitted = s.submitSeq !== prev.submitSeq;
      const timedOut = s.timeoutFlashCount > prev.timeoutFlashCount;
      const orderChanged = s.orders[0]?.orderIndex !== prev.orders[0]?.orderIndex;

      // 재료 쌓기 / 비우기 / 패스
      if (s.currentBurger.length > prev.currentBurger.length) {
        const top = s.currentBurger[s.currentBurger.length - 1];
        sfx(s.isFeverActive ? 'feverStack' : 'stack', top);
      } else if (!submitted && !timedOut) {
        if (orderChanged && prev.orders[0] && prev.orders[0].type !== 'fever' && s.hp < prev.hp) sfx('pass');
        else if (s.currentBurger.length === 0 && prev.currentBurger.length > 0 && !orderChanged) sfx('cancel');
      }

      // 완성 / 오답
      if (submitted) {
        if (s.submitFlash === 'wrong') sfx('fail');
        else if (s.submitFlash === 'correct') {
          if (s.lastWasFeverClear) sfx('feverClear');
          else if (s.lastComboOnSubmit >= 1) sfx('combo', s.lastComboOnSubmit);
          else if (s.lastClearJudgement === 'perfect') sfx('perfect');
          else sfx('clear');
        }
      }

      if (timedOut) sfx('timeout');
      if (s.feverResultSeq > prev.feverResultSeq && s.lastFeverResultCount === 0) sfx('feverMiss');
      if (s.attackReceivedFlashCount > prev.attackReceivedFlashCount) sfx('attacked');

      if (s.isFeverActive && !prev.isFeverActive) {
        feverWarned = false;
        sfx('feverStart');
      }

      // 피버 종료 임박 + 쌓아 둔 재료가 있으면 한 번 알림
      const active = s.orders[0];
      if (s.isFeverActive && active?.type === 'fever' && !feverWarned && s.currentBurger.length > 0) {
        if (active.timeLimit - active.elapsed <= FEVER_WARN_SECONDS) {
          feverWarned = true;
          sfx('feverWarn');
        }
      }
    });

    return () => {
      unsub();
      bgm.stop();
    };
  }, []);
}
