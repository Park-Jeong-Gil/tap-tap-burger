"use client";

import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { Ingredient } from "@/types";
import { useGameStore } from "@/stores/gameStore";
import { ORDER_REFRESH_DELAY_MS } from "@/lib/constants";
import BurgerStack from "./BurgerStack";
import OrderPreview from "./OrderPreview";
import { useLocale } from "@/providers/LocaleProvider";
import { haptic } from "@/lib/haptics";
import HapticSwitch from "@/components/ui/HapticSwitch";
import { FEVER_WARN_SECONDS } from "@/hooks/useGameHaptics";

interface InputPanelProps {
  allowedActions?: string[];
  // 지정 시 store 액션 대신 이 함수로 입력을 위임 (협동 모드: 호스트 시뮬레이션 / 게스트 전송)
  dispatch?: (action: string) => void;
}

const KEY_HINTS: Record<string, string> = {
  patty: "W",
  cheese: "S",
  veggie: "A",
  sauce: "D",
  onion: "Q",
  tomato: "E",
  cancel: "ESC",
  submit: "SPACE",
};

const INGREDIENT_IMAGES: Record<string, string> = {
  patty: "/ingredient/patty.png",
  cheese: "/ingredient/cheese.png",
  veggie: "/ingredient/vegetable.png",
  sauce: "/ingredient/sauce.png",
  onion: "/ingredient/onion.png",
  tomato: "/ingredient/tomato.png",
  submit: "/ingredient/bun_top.png",
};

// 게임 입력 버튼: 손가락이 닿는 순간(pointerdown) 바로 반응
// - iOS Safari의 click은 손을 뗄 때 발생해 반응이 늦고, 그 사이 쌓기 애니메이션이 생략된 듯 "뚝" 나타났음
// - 키보드로 버튼을 누른 경우만 click으로 처리
//   (터치 후 따라오는 click은 무시: iOS 진동용 투명 스위치를 탭하면 click.detail이 0으로 와서
//    키보드 클릭으로 오인 → 재료가 2개씩 쌓였음. detail 값에 의존하지 않고 직전 터치 여부로 판단)
const lastPointerDownAt = new WeakMap<EventTarget, number>();
const CLICK_AFTER_POINTER_MS = 1000;

function pressHandlers(disabled: boolean, onPress: () => void) {
  return {
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      lastPointerDownAt.set(e.currentTarget, performance.now());
      if (disabled || !e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
      // 마우스로 눌러도 버튼에 포커스가 남지 않게 (이후 Space/Enter가 버튼 클릭으로 중복 입력되는 것 방지)
      if (e.pointerType === "mouse") e.preventDefault();
      onPress();
    },
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
      if (disabled) return;
      const target = e.target as HTMLElement;
      if (target.classList?.contains("haptic-switch")) return; // 진동 스위치 탭 → 이미 pointerdown에서 처리
      const last = lastPointerDownAt.get(e.currentTarget) ?? -Infinity;
      if (performance.now() - last < CLICK_AFTER_POINTER_MS) return; // 터치/마우스 뒤따라오는 click
      if (e.detail !== 0) return; // 키보드 활성화만 허용
      onPress();
    },
  };
}

function InputBtn({
  action,
  label,
  className,
  disabled,
  showKey,
  icon,
  onClick,
}: {
  action: string;
  label: string;
  className: string;
  disabled: boolean;
  showKey: boolean;
  icon?: React.ReactNode;
  onClick: () => void;
}) {
  const hasImage = action in INGREDIENT_IMAGES;
  return (
    // 잠김은 disabled 대신 aria-disabled로 표시:
    // 동작은 손가락이 닿는 순간(pointerdown) 일어나고 iOS 진동 스위치는 손을 뗀 뒤 켜지는데,
    // 그 사이(완성 직후 주문 전환 잠금 등) 진짜 disabled가 되면 진동이 빠졌음
    <button
      type="button"
      className={`input-btn ${className}`}
      {...pressHandlers(disabled, onClick)}
      aria-disabled={disabled}
    >
      {icon && <span className="input-btn__img">{icon}</span>}
      {!icon && hasImage && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={INGREDIENT_IMAGES[action]}
          alt={label}
          className="input-btn__img"
        />
      )}
      <span className="input-btn__label">{label}</span>
      {showKey && <kbd className="input-btn__key">{KEY_HINTS[action]}</kbd>}
      <HapticSwitch />
    </button>
  );
}

export default function InputPanel({ allowedActions, dispatch }: InputPanelProps) {
  const { t } = useLocale();
  const addIngredient = useGameStore((s) => s.addIngredient);
  const clearBurger = useGameStore((s) => s.clearBurger);
  const submitBurger = useGameStore((s) => s.submitBurger);
  const passOrder = useGameStore((s) => s.passOrder);
  const currentBurger = useGameStore((s) => s.currentBurger);
  const status = useGameStore((s) => s.status);
  const orders = useGameStore((s) => s.orders);
  const inputLockedAt = useGameStore((s) => s.inputLockedAt);
  const isFeverActive = useGameStore((s) => s.isFeverActive);
  const feverIngredient = useGameStore((s) => s.feverIngredient);

  const firstOrder = orders[0] ?? null;
  // 피버 종료 임박 + 쌓은 재료가 있으면 완성 버튼 강조
  const feverEnding =
    isFeverActive &&
    firstOrder?.type === "fever" &&
    currentBurger.length > 0 &&
    firstOrder.timeLimit - firstOrder.elapsed <= FEVER_WARN_SECONDS;
  const isPlaying = status === "playing";

  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(hover: hover) and (pointer: fine)");
    setIsDesktop(mq.matches);
    const handler = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  // 주문 전환 직후 입력 잠금 (ORDER_REFRESH_DELAY_MS)
  // 잠금 여부를 "현재 inputLockedAt" 기준으로 파생 — 잠금 중에 게임이 초기화(inputLockedAt=0)되면 즉시 해제된다.
  // (이전 구현은 잠금 타이머가 초기화로 취소되면 버튼이 다음 주문 시간 초과까지 계속 비활성화됐음:
  //  시간 초과로 게임오버 직후 빠르게 '다시 시작'을 누르면 발생)
  const [expiredLockAt, setExpiredLockAt] = useState(0);
  useEffect(() => {
    if (inputLockedAt === 0) return;
    const remaining = Math.max(0, ORDER_REFRESH_DELAY_MS - (Date.now() - inputLockedAt));
    const t = setTimeout(() => setExpiredLockAt(inputLockedAt), remaining);
    return () => clearTimeout(t);
  }, [inputLockedAt]);
  const inputBlocked = inputLockedAt > 0 && expiredLockAt !== inputLockedAt;

  const isAllowed = (action: string) => {
    if (isFeverActive) {
      if (action === "submit") return true;
      return feverIngredient === action;
    }
    return !allowedActions || allowedActions.includes(action);
  };

  const handleAction = (action: string | Ingredient) => {
    if (status !== "playing" || !isAllowed(action as string)) return;
    // 재료 쌓기: 키보드 타건 정도의 가벼운 진동 (누른 사람에게만)
    if (action !== "submit" && action !== "cancel" && !inputBlocked) {
      haptic(isFeverActive ? "feverTap" : "tap");
    }
    if (dispatch) {
      dispatch(action as string);
      return;
    }
    if (action === "cancel") clearBurger();
    else if (action === "submit") submitBurger();
    else addIngredient(action as Ingredient);
  };

  const handlePass = () => {
    if (dispatch) dispatch("pass");
    else passOrder();
  };

  return (
    <div className="ingame__bottom">
      {/* Play area: target order (left) | current burger stack (right) */}
      <div className="ingame__play-area">
        <div className="ingame__order-wrap">
          <div
            className={`ingame__order-col${!isPlaying ? " ingame__order-col--hidden" : ""}`}
          >
            <AnimatePresence mode="wait">
              {isPlaying && firstOrder && (
                <motion.div
                  key={firstOrder.orderIndex}
                  style={{ width: "100%", height: "100%", position: "relative", zIndex: 3 }}
                  initial={{ scale: 0.84, opacity: 0, y: 8 }}
                  animate={{ scale: 1, opacity: 1, y: 0 }}
                  transition={{ type: "spring", stiffness: 360, damping: 28 }}
                  exit={{
                    x: -80,
                    scale: 0.88,
                    opacity: 0,
                    transition: { duration: 0.19, ease: "easeIn" },
                  }}
                >
                  <OrderPreview
                    order={firstOrder}
                    submittedCount={currentBurger.length}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {isPlaying && firstOrder && !isFeverActive && (
            <button
              type="button"
              className="ingame__pass-btn"
              {...pressHandlers(inputBlocked, handlePass)}
              aria-disabled={inputBlocked}
            >
              <span className="ingame__pass-btn__label">{t.passBtn}{isDesktop ? " (P)" : ""}</span>
              <span className="ingame__pass-btn__cost">{t.passHpCost}</span>
              <HapticSwitch />
            </button>
          )}
        </div>
        <div className="ingame__burger-area">
          <BurgerStack ingredients={currentBurger} />
        </div>
      </div>

      {/* Controls: [ingredients 2×3] [submit] */}
      <div className="ingame__controls">
        <div className="ingame__grid">
          <InputBtn
            action="veggie"
            label={t.veggieBtn}
            className="input-btn--veggie"
            disabled={!isAllowed("veggie") || inputBlocked}
            showKey={isDesktop}
            onClick={() => handleAction("veggie")}
          />
          <InputBtn
            action="sauce"
            label={t.sauceBtn}
            className="input-btn--sauce"
            disabled={!isAllowed("sauce") || inputBlocked}
            showKey={isDesktop}
            onClick={() => handleAction("sauce")}
          />
          <InputBtn
            action="cheese"
            label={t.cheeseBtn}
            className="input-btn--cheese"
            disabled={!isAllowed("cheese") || inputBlocked}
            showKey={isDesktop}
            onClick={() => handleAction("cheese")}
          />
          <InputBtn
            action="patty"
            label={t.pattyBtn}
            className="input-btn--patty"
            disabled={!isAllowed("patty") || inputBlocked}
            showKey={isDesktop}
            onClick={() => handleAction("patty")}
          />
          <InputBtn
            action="onion"
            label={t.onionBtn}
            className="input-btn--onion"
            disabled={!isAllowed("onion") || inputBlocked}
            showKey={isDesktop}
            onClick={() => handleAction("onion")}
          />
          <InputBtn
            action="tomato"
            label={t.tomatoBtn}
            className="input-btn--tomato"
            disabled={!isAllowed("tomato") || inputBlocked}
            showKey={isDesktop}
            onClick={() => handleAction("tomato")}
          />
        </div>

        <InputBtn
          action="submit"
          label={t.serveBtn}
          className={`input-btn--submit${feverEnding ? " input-btn--alert" : ""}`}
          disabled={!isAllowed("submit") || inputBlocked}
          showKey={isDesktop}
          onClick={() => handleAction("submit")}
        />
      </div>
    </div>
  );
}
