'use client';

// ─── 진동(햅틱) ─────────────────────────────────────
// - 안드로이드 등: Vibration API로 상황별 강약/패턴을 다르게
// - iOS Safari: Vibration API 미지원 → <input type="checkbox" switch> 토글 시 나는 "톡" 진동으로 대체 (세기 조절 불가)
//   · iOS 26.5+: 손가락이 진짜 스위치를 탭할 때만 진동 → 게임 버튼마다 투명 스위치(HapticSwitch)를 덮어 탭마다 "톡"
//   · iOS 17.4~26.4: 코드로 스위치를 눌러도 진동 → 이벤트별 "톡" 횟수 패턴을 추가로 재생
//     (탭으로 생긴 이벤트는 첫 "톡"을 투명 스위치가 이미 냈으므로 두 번째부터 재생)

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

// iOS용: 각 숫자 = 앞 "톡"과의 간격(ms). 횟수가 많을수록 강한 이벤트
const IOS_PATTERNS: Record<HapticKind, number[]> = {
  tap: [0],
  feverTap: [0],
  clear: [0],
  combo: [0, 90],
  fail: [0, 80, 80],
  timeout: [0, 110],
  feverStart: [0, 90, 90],
  feverWarn: [0, 150],
  feverClear: [0, 80, 80, 80],
  attacked: [0, 70],
  gameOver: [0, 180, 180],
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
  // 켰을 때 바로 느낌 확인 (iOS는 토글 버튼의 투명 스위치가 직접 진동을 냄)
  if (enabled && !isIOS()) haptic('clear');
}

export function subscribeHaptics(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

// iOS: 숨긴 스위치를 "새로 만들어 켜는" 순간 나는 진동을 이용
// (같은 스위치를 재사용하면 켜짐/꺼짐이 번갈아 일어나 진동이 나지 않을 수 있음)
function iosTick() {
  const label = document.createElement('label');
  label.setAttribute('aria-hidden', 'true');
  label.style.display = 'none';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  label.appendChild(input);
  document.head.appendChild(label);
  label.click();
  label.remove();
}

let iosTimers: ReturnType<typeof setTimeout>[] = [];

function playIos(delays: number[], skipFirst = false) {
  // 새 진동이 오면 이전 패턴의 남은 "톡"은 취소 (연타 시 진동이 밀리지 않게)
  iosTimers.forEach(clearTimeout);
  iosTimers = [];
  let at = 0;
  delays.forEach((gap, i) => {
    at += gap;
    if (i === 0) {
      if (!skipFirst) iosTick();
    } else iosTimers.push(setTimeout(iosTick, at));
  });
}

// 손가락이 화면에 닿아 있는 동안 요청된 iOS 진동 → 손을 뗄 때(touchend) 재생
// iOS는 touchend/click 처리 중일 때만 "사용자 동작"으로 인정해 진동을 허용함
let touchActive = false;
let pendingIos: number[] | null = null;

function flushIos() {
  touchActive = false;
  if (!pendingIos) return;
  const delays = pendingIos;
  pendingIos = null;
  try {
    playIos(delays, true); // 첫 "톡"은 탭한 투명 스위치가 냄
  } catch {
    // 무시
  }
}

if (typeof window !== 'undefined' && isIOS()) {
  const start = () => {
    touchActive = true;
  };
  window.addEventListener('touchstart', start, { capture: true, passive: true });
  window.addEventListener('pointerdown', start, true);
  window.addEventListener('touchend', flushIos, { capture: true, passive: true });
  window.addEventListener('touchcancel', flushIos, { capture: true, passive: true });
  // touch 이벤트가 오지 않는 경우 대비
  window.addEventListener('pointerup', flushIos, true);
  window.addEventListener('pointercancel', flushIos, true);
}

export function haptic(kind: HapticKind) {
  if (typeof window === 'undefined' || !isHapticsEnabled()) return;
  try {
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(PATTERNS[kind]);
      return;
    }
    if (!isIOS()) return;
    const delays = IOS_PATTERNS[kind];
    if (touchActive) {
      // 같은 터치 중 여러 번 요청되면 더 강한(횟수 많은) 패턴만 남김
      if (!pendingIos || delays.length >= pendingIos.length) pendingIos = delays;
      return;
    }
    playIos(delays);
  } catch {
    // 진동 실패는 게임에 영향 없음
  }
}
