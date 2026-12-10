"use client";

import { useRef, useEffect } from "react";
import type { Order, Ingredient } from "@/types";
import { FEVER_SCORE_PER_STACK } from "@/lib/constants";
import { useLocale } from "@/providers/LocaleProvider";

const INGREDIENT_IMAGES: Record<Ingredient, string> = {
  patty: "/ingredient/patty.png",
  cheese: "/ingredient/cheese.png",
  veggie: "/ingredient/vegetable.png",
  sauce: "/ingredient/sauce.png",
  onion: "/ingredient/onion.png",
  tomato: "/ingredient/tomato.png",
};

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

  // 재료가 바뀔 때마다 food가 ingame__order-col 영역을 넘으면 너비를 줄여서 축소
  // ingame__order-col은 flex:1 in wrapper → definite height → 측정 기준으로 사용 가능
  // 화면 크기 변경(회전/창 크기 조절) 시에도 다시 계산 — 이전 축소값이 남아 극소화되는 문제 방지
  useEffect(() => {
    const fit = () => {
      const container = containerRef.current;
      const food = foodRef.current;
      if (!container || !food) return;

      food.style.width = "100%";
      food.style.margin = "";

      const orderCol = container.closest(".ingame__order-col");
      if (!orderCol) return;

      const columnBottom = orderCol.getBoundingClientRect().bottom;
      const foodTop = food.getBoundingClientRect().top;
      const availableH = columnBottom - foodTop;
      const naturalH = food.scrollHeight;

      if (naturalH > availableH && availableH > 0) {
        const scale = availableH / naturalH;
        food.style.width = `${scale * 100}%`;
        food.style.margin = "0 auto";
      }
    };

    fit();
    let frame = 0;
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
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
          <p className="order-preview__fever-text">
            {t.feverInstructions}
          </p>
          {feverIngredient && (
            <div className="order-preview__fever-target">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={INGREDIENT_IMAGES[feverIngredient]} alt={feverIngredient} />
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
            src="/ingredient/bun_bottom.png"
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
                <img src={INGREDIENT_IMAGES[ing]} alt={ing} />
                {isDone && <span className="order-preview__check">✓</span>}
              </div>
            );
          })}

          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/ingredient/bun_top.png"
            alt="bun-top"
            className="order-preview__bun order-preview__bun--top"
          />
        </div>
      )}
    </div>
  );
}
