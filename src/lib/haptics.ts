'use client';

// ─── 진동(햅틱) ─────────────────────────────────────
// - 안드로이드 등: Vibration API로 상황별 강약/패턴을 다르게
// - iOS Safari: Vibration API 미지원 → <input type="checkbox" switch> 토글 시 나는 가벼운 "톡" 진동으로 대체
//   (iOS 18+, 세기 조절 불가, 화면을 누른 순간에만 동작)

export type HapticKind =
  | 'tap' // 재료 쌓기 (키보드 타건 정도)
  | 'feverTap' // 피버 중 쌓기
  | 'clear' // 주문 완성
  | 'combo' // 콤보 완성
  | 'fail' // 오답
  | 'timeout' // 시간 초과
  | 'feverStart' // 피버 시작
  | 'feverWarn' // 피버 종료 임박 (완성 알림)
  | 'feverClear' // 피버 완성
  | 'attacked' // 대전: 공격 받음
  | 'gameOver';

// 숫자 = 진동 ms, 배열 = [진동, 쉼, 진동, ...]
const PATTERNS: Record<HapticKind, number | number[]> = {
  tap: 8,
  feverTap: 10,
  clear: 22,
  combo: [18, 40, 30],
  fail: [70, 50, 70],
  timeout: [50, 40, 50],
  feverStart: [25, 40, 25, 40, 60],
  feverWarn: [15, 70, 15],
  feverClear: [30, 40, 30, 40, 100],
  attacked: [40, 30, 60],
  gameOver: 220,
};

const STORAGE_KEY = 'ttb_haptics';
const listeners = new Set<() => void>();

export function isHapticsEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  return localStorage.getItem(STORAGE_KEY) !== 'off';
}

export function setHapticsEnabled(enabled: boolean) {
  localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off');
  listeners.forEach((l) => l());
  if (enabled) haptic('clear'); // 켰을 때 바로 느낌 확인
}

export function subscribeHaptics(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

let iosSwitchLabel: HTMLLabelElement | null = null;

function iosTick() {
  if (!iosSwitchLabel) {
    const label = document.createElement('label');
    label.setAttribute('aria-hidden', 'true');
    label.style.cssText =
      'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    label.appendChild(input);
    document.body.appendChild(label);
    iosSwitchLabel = label;
  }
  iosSwitchLabel.click();
}

export function haptic(kind: HapticKind) {
  if (typeof window === 'undefined' || !isHapticsEnabled()) return;
  try {
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(PATTERNS[kind]);
      return;
    }
    if (isIOS()) iosTick();
  } catch {
    // 진동 실패는 게임에 영향 없음
  }
}
