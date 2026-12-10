"use client";

import { useSyncExternalStore } from "react";
import { isHapticsEnabled, isIOS, subscribeHaptics } from "@/lib/haptics";

const noopSubscribe = () => () => {};

// iOS Safari 진동용 투명 스위치
// iOS 26.5부터 코드로 누른 스위치(click())로는 진동이 나지 않음 → 버튼 위에 투명한 진짜 스위치를 덮어
// 손가락이 실제로 스위치를 탭하게 해서 시스템 "톡" 진동을 낸다. (탭 1번 = 톡 1번, 세기/패턴 조절 불가)
// 탭 이벤트는 그대로 부모 버튼으로 전달되므로 버튼 동작에는 영향 없음.
export default function HapticSwitch({
  disabled = false,
  always = false, // 진동 설정이 꺼져 있어도 표시 (진동 켜기/끄기 토글용)
}: {
  disabled?: boolean;
  always?: boolean;
}) {
  const ios = useSyncExternalStore(noopSubscribe, isIOS, () => false);
  const enabled = useSyncExternalStore(subscribeHaptics, isHapticsEnabled, () => false);
  if (!ios || (!enabled && !always)) return null;
  return (
    <input
      ref={(el) => {
        el?.setAttribute("switch", "");
      }}
      type="checkbox"
      className="haptic-switch"
      tabIndex={-1}
      aria-hidden="true"
      disabled={disabled}
    />
  );
}
