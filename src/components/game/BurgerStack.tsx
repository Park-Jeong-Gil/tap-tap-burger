'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Ingredient } from '@/types';
import { useGameStore } from '@/stores/gameStore';

const INGREDIENT_IMAGES: Record<Ingredient, string> = {
  patty:  '/ingredient/patty.png',
  cheese: '/ingredient/cheese.png',
  veggie: '/ingredient/vegetable.png',
  sauce:  '/ingredient/sauce.png',
  onion:  '/ingredient/onion.png',
  tomato: '/ingredient/tomato.png',
};

interface BurgerStackProps {
  ingredients: Ingredient[];
}

const CAMERA_TOP_LOCK_RATIO = 0.42;
const CAMERA_LOCK_RAMP_PX = 120;

export default function BurgerStack({ ingredients }: BurgerStackProps) {
  const submitFlash = useGameStore((s) => s.submitFlash);
  const clearFlash = useGameStore((s) => s.clearFlash);
  // 완성 플래시 동안 재료 스냅샷 유지 (currentBurger는 즉시 리셋되므로)
  const lastSubmittedBurger = useGameStore((s) => s.lastSubmittedBurger);

  const flashTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevFlash = useRef<'correct' | 'wrong' | null>(null);

  // 바닥 번 등장 애니메이션 트리거 (correct flash 해제 후)
  const [freshBun, setFreshBun] = useState(false);
  const freshBunTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 카메라 효과: 버거가 영역을 넘으면 최상단을 따라감
  const stackRef = useRef<HTMLDivElement>(null);
  const foodRef = useRef<HTMLDivElement>(null);
  const [cameraY, setCameraY] = useState(0);

  // 재료가 추가되면 버거가 가운데 정렬로 인해 레이아웃상 한 칸씩 "뚝" 내려감 →
  // 이전 위치에서 새 위치로 부드럽게 미끄러지도록 애니메이션 (FLIP)
  const flipRef = useRef<HTMLDivElement>(null);
  const prevBottomRef = useRef<number | null>(null);
  const prevCountRef = useRef(0);

  // 600ms 후 flash 해제 (제출 애니메이션 완료 대기)
  useEffect(() => {
    if (!submitFlash) return;
    if (flashTimeout.current) clearTimeout(flashTimeout.current);
    flashTimeout.current = setTimeout(clearFlash, 600);
    return () => { if (flashTimeout.current) clearTimeout(flashTimeout.current); };
  }, [submitFlash, clearFlash]);

  // correct → null 전환 감지 → 바닥 번 등장 애니메이션
  useEffect(() => {
    if (prevFlash.current === 'correct' && submitFlash === null) {
      if (freshBunTimer.current) clearTimeout(freshBunTimer.current);
      setFreshBun(true);
      freshBunTimer.current = setTimeout(() => setFreshBun(false), 400);
    }
    prevFlash.current = submitFlash;
  }, [submitFlash]);

  const isSubmitting = submitFlash === 'correct';
  // 제출 중에는 스냅샷 재료를 표시, 그 외엔 현재 쌓는 중인 재료
  const displayIngredients = isSubmitting ? lastSubmittedBurger : ingredients;

  useLayoutEffect(() => {
    const flip = flipRef.current;
    const cam = flip?.parentElement;
    if (!flip || !cam) return;
    // transform 영향을 받지 않는 레이아웃 값: 버거 하단(아래 번) 위치
    const bottom = cam.offsetTop + cam.offsetHeight;
    const prevBottom = prevBottomRef.current;
    const count = displayIngredients.length;
    const prevCount = prevCountRef.current;
    prevBottomRef.current = bottom;
    prevCountRef.current = count;
    // 재료가 늘었을 때만 (제출/초기화 시에는 제출 애니메이션이 따로 있음)
    if (prevBottom === null || isSubmitting || count <= prevCount) return;
    const delta = prevBottom - bottom;
    if (Math.abs(delta) < 0.5) return;
    flip.style.transition = 'none';
    flip.style.transform = `translateY(${delta}px)`;
    void flip.offsetHeight; // 시작 위치 적용
    flip.style.transition = 'transform 0.16s ease-out';
    flip.style.transform = 'translateY(0)';
  }, [displayIngredients, isSubmitting]);

  // 재료가 변할 때마다 카메라 위치 재계산
  useEffect(() => {
    const stack = stackRef.current;
    const food = foodRef.current;
    if (!stack || !food) return;
    const stackHeight = stack.clientHeight;
    const foodHeight = food.scrollHeight;
    const overflow = Math.max(0, foodHeight - stackHeight);

    if (overflow === 0) {
      setCameraY(0);
      return;
    }

    // overflow 초반에는 자연스럽게 따라가고, 일정 높이 이후엔 상단을 중앙 근처에 고정한다.
    const centeredTop = overflow / 2;
    const lockedTop = stackHeight * CAMERA_TOP_LOCK_RATIO;
    const lockProgress = Math.min(1, overflow / CAMERA_LOCK_RAMP_PX);
    const targetTop = centeredTop + (lockedTop - centeredTop) * lockProgress;
    const nextCameraY = overflow / 2 + targetTop;
    setCameraY(nextCameraY);
  }, [displayIngredients]);

  return (
    <div className="burger-stack" ref={stackRef}>
      {/* ── 카메라 래퍼: translateY로 버거 상단을 따라감 ── */}
      {/* 제출 중엔 전환 없음 → scale 애니메이션과 충돌 방지 */}
      <div
        className="burger-camera"
        style={{
          transform: `translateY(${cameraY}px)`,
          transition: submitFlash !== null ? 'none' : 'transform 0.12s ease-out',
        }}
      >
        {/* ── 재료 추가 시 아래 번이 부드럽게 내려가도록 하는 래퍼 ── */}
        <div ref={flipRef} className="burger-flip">
        {/* ── 음식 레이어 (제출 시 통째로 애니메이션) ── */}
        <div ref={foodRef} className={`burger-food${isSubmitting ? ' burger-food--submitting' : ''}`}>
          {/* 아래 번 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/ingredient/bun_bottom.png"
            alt="bun-bottom"
            className={`burger-bun${freshBun ? ' burger-bun--fresh' : ''}`}
          />

          {/* 재료 레이어 (아래→위, column-reverse로 쌓임) */}
          {displayIngredients.map((ing, i) => (
            <div key={i} className={`ingredient-layer ingredient-layer--${ing}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={INGREDIENT_IMAGES[ing]} alt={ing} />
            </div>
          ))}

          {/* 완성 시 위 번 (food 레이어와 함께 애니메이션) */}
          {isSubmitting && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src="/ingredient/bun_top.png"
              alt="bun-top"
              className="burger-bun burger-bun--top"
            />
          )}
        </div>
        </div>
      </div>
    </div>
  );
}
