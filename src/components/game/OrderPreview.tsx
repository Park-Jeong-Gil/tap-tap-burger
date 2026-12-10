"use client";

import { useRef, useEffect } from "react";
import type { Order, Ingredient } from "@/types";
import { FEVER_SCORE_PER_STACK } from "@/lib/constants";
import { FEVER_WARN_SECONDS } from "@/hooks/useGameHaptics";
import { useLocale } from "@/providers/LocaleProvider";
import { BUN_BOTTOM_IMAGE, BUN_TOP_IMAGE, INGREDIENT_IMAGE } from "@/lib/ingredientImages";


interface OrderPreviewProps {
  order: Order;
  submittedCount: number;
}

export default function OrderPreview({
  order,
  submittedCount,
}: OrderPreviewProps) {
  const { t } = useLocale();
  const containerRef = useRef<HTMLDivElement>(null);
  const foodRef = useRef<HTMLDivElement>(null);

  const remaining = Math.max(0, order.timeLimit - order.elapsed);
  const timePct = (remaining / order.timeLimit) * 100;
  const isUrgent = timePct < 30;
  const isFever = order.type === "fever";
  const feverIngredient = order.feverIngredient ?? order.ingredients[0];
  const remainingText =
    isFever && remaining < 1
      ? `${remaining.toFixed(1)}s`
      : `${Math.ceil(remaining)}s`;

  // 주문서 버거가 카드 영역(ingame__order-col) 높이를 넘으면 맞춰 줄인다.
  // 1) 먼저 재료 사이 간격을 좁혀서(--stack-squeeze) 버거 폭을 최대한 유지
  // 2) 그래도 넘치면 버거 전체 폭을 줄인다
  // 측정은 transform(등장 애니메이션 scale 0.84)의 영향을 받지 않는 레이아웃 값(offsetTop/clientHeight)으로 한다.
  // 이미지 로드 완료 / 카드 영역 크기 변경 / 화면 크기 변경 시 다시 계산.
  useEffect(() => {
    const fit = () => {
      const container = containerRef.current;
      const food = foodRef.current;
      if (!container || !food) return;
      const col = container.closest<HTMLElement>(".ingame__order-col");
      if (!col) return;

      food.style.width = "100%";
      food.style.margin = "";
      food.style.setProperty("--stack-squeeze", "0");

      let top = 0;
      let el: HTMLElement | null = food;
      while (el && el !== col) {
        top += el.offsetTop;
        el = el.offsetParent as HTMLElement | null;
      }
      if (el !== col) {
        // offsetParent 체인이 col에 닿지 않는 경우(레이아웃 변경 등) 대비
        top = food.getBoundingClientRect().top - col.getBoundingClientRect().top;
      }
      // 카드(order-preview)의 버거 아래 여백·테두리까지 col 안에 들어가야 테두리가 잘리지 않음
      const card = food.offsetParent as HTMLElement | null;
      const bottomInset = card ? Math.max(0, card.offsetHeight - (food.offsetTop + food.offsetHeight)) : 0;
      const available = col.clientHeight - top - bottomInset;
      if (available <= 0) return;

      const natural = food.scrollHeight;
      if (natural <= available) return;

      // 1단계: 재료 간격 좁히기 (높이는 squeeze 값에 비례해 줄어듦)
      food.style.setProperty("--stack-squeeze", "1");
      const squeezed = food.scrollHeight;
      if (squeezed <= available && natural > squeezed) {
        const amount = (natural - available) / (natural - squeezed);
        food.style.setProperty("--stack-squeeze", String(Math.min(1, Math.max(0, amount))));
        return;
      }

      // 2단계: 최대로 좁혀도 넘치면 폭을 줄여서 맞춤 (재료 margin %가 폭 기준이라 높이도 비례 축소)
      const scale = available / squeezed;
      food.style.width = `${scale * 100}%`;
      food.style.margin = "0 auto";
    };

    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };

    fit();
    const food = foodRef.current;
    food?.addEventListener("load", schedule, true); // 이미지 로드 후 실제 높이로 재계산
    window.addEventListener("resize", schedule);
    const col = containerRef.current?.closest<HTMLElement>(".ingame__order-col");
    const observer = col && typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    if (col && observer) observer.observe(col);

    return () => {
      cancelAnimationFrame(frame);
      food?.removeEventListener("load", schedule, true);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
    };
  }, [order.ingredients, order.type]);

  return (
    <div
      className={[
        "order-preview",
        isUrgent ? "order-preview--urgent" : "",
        isFever ? "order-preview--fever" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      ref={containerRef}
    >
      {/* Header: order number + remaining time */}
      <div className="order-preview__header">
        <span className="order-preview__index">
          {isFever ? t.feverTime : `${t.orderPrefix} #${order.orderIndex + 1}`}
        </span>
        <span
          className={`order-preview__time${isUrgent ? " order-preview__time--urgent" : ""}`}
        >
          {remainingText}
        </span>
      </div>

      {/* Timer bar */}
      <div className="order-preview__timer-wrap">
        <div
          className={`order-preview__timer-bar${isUrgent ? " order-preview__timer-bar--urgent" : ""}`}
          style={{ width: `${timePct}%` }}
        />
      </div>

      {isFever ? (
        <div className="order-preview__fever">
          {remaining <= FEVER_WARN_SECONDS && submittedCount > 0 ? (
            <p className="order-preview__fever-text order-preview__fever-alert">
              {t.feverServeNow}
            </p>
          ) : (
            <p className="order-preview__fever-text">
              {t.feverInstructions}
            </p>
          )}
          {feverIngredient && (
            <div className="order-preview__fever-target">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={INGREDIENT_IMAGE[feverIngredient].src} alt={feverIngredient} />
            </div>
          )}
          <p className="order-preview__fever-count">
            {t.stacked}: {submittedCount}
          </p>
          <p className="order-preview__fever-score">
            {t.expected}: +{(submittedCount * FEVER_SCORE_PER_STACK).toLocaleString()}
          </p>
        </div>
      ) : (
        <div className="order-preview__food" ref={foodRef}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={BUN_BOTTOM_IMAGE.src}
            width={BUN_BOTTOM_IMAGE.width}
            height={BUN_BOTTOM_IMAGE.height}
            alt="bun-bottom"
            className="order-preview__bun"
          />

          {order.ingredients.map((ing, i) => {
            const isDone = i < submittedCount;
            const isCurrent = i === submittedCount;
            return (
              <div
                key={i}
                className={[
                  "order-preview__layer",
                  `order-preview__layer--${ing}`,
                  isDone ? "order-preview__layer--done" : "",
                  isCurrent ? "order-preview__layer--current" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={INGREDIENT_IMAGE[ing].src}
                  width={INGREDIENT_IMAGE[ing].width}
                  height={INGREDIENT_IMAGE[ing].height}
                  alt={ing}
                />
                {isDone && <span className="order-preview__check">✓</span>}
              </div>
            );
          })}

          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={BUN_TOP_IMAGE.src}
            width={BUN_TOP_IMAGE.width}
            height={BUN_TOP_IMAGE.height}
            alt="bun-top"
            className="order-preview__bun order-preview__bun--top"
          />
        </div>
      )}
    </div>
  );
}
