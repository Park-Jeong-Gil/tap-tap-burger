'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Ingredient } from '@/types';
import { useGameStore } from '@/stores/gameStore';
import { BUN_BOTTOM_IMAGE, BUN_TOP_IMAGE, INGREDIENT_IMAGE, preloadIngredientImages } from '@/lib/ingredientImages';


interface BurgerStackProps {
  ingredients: Ingredient[];
}

const CAMERA_TOP_LOCK_RATIO = 0.42;
const CAMERA_LOCK_RAMP_PX = 120;

// 쌓기 모션 시간 (ms)
const DROP_MS = 220; // 새 재료가 위에서 떨어짐
const SETTLE_MS = 170; // 아래 번이 새 위치로 미끄러짐
const CAMERA_MS = 170; // 카메라가 버거 상단을 따라감
const DROP_FROM_PX = -60;

const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

// 매 프레임 직접 값을 계산해 적용하는 트윈 (CSS 애니메이션/트랜지션 대신)
// iOS Safari는 CSS 애니메이션을 별도 레이어로 넘기는 과정에서 시작 직전 한 프레임에
// 최종 위치를 먼저 그리는 경우가 있어, 쌓을 때마다 위아래로 "팔딱"이는 것처럼 보였음.
// 여기서는 시작 값을 그리기 전에(layout effect 안에서) 바로 적용하므로 첫 프레임부터 정확하다.
function tween(duration: number, apply: (p: number) => void, onDone?: () => void) {
  let raf = 0;
  const start = performance.now();
  apply(0);
  const step = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - start) / duration));
    apply(easeOutCubic(t));
    if (t < 1) raf = requestAnimationFrame(step);
    else onDone?.();
  };
  raf = requestAnimationFrame(step);
  return () => cancelAnimationFrame(raf);
}

function calcCameraY(stackHeight: number, foodHeight: number) {
  const overflow = Math.max(0, foodHeight - stackHeight);
  if (overflow === 0) return 0;
  // overflow 초반에는 자연스럽게 따라가고, 일정 높이 이후엔 상단을 중앙 근처에 고정한다.
  const centeredTop = overflow / 2;
  const lockedTop = stackHeight * CAMERA_TOP_LOCK_RATIO;
  const lockProgress = Math.min(1, overflow / CAMERA_LOCK_RAMP_PX);
  const targetTop = centeredTop + (lockedTop - centeredTop) * lockProgress;
  return overflow / 2 + targetTop;
}

export default function BurgerStack({ ingredients }: BurgerStackProps) {
  const submitFlash = useGameStore((s) => s.submitFlash);
  const clearFlash = useGameStore((s) => s.clearFlash);
  // 완성 플래시 동안 재료 스냅샷 유지 (currentBurger는 즉시 리셋되므로)
  const lastSubmittedBurger = useGameStore((s) => s.lastSubmittedBurger);
  const isGameOver = useGameStore((s) => s.status === 'gameover');

  const flashTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevFlash = useRef<'correct' | 'wrong' | null>(null);

  // 바닥 번 등장 애니메이션 트리거 (correct flash 해제 후)
  const [freshBun, setFreshBun] = useState(false);
  const freshBunTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 카메라 효과: 버거가 영역을 넘으면 최상단을 따라감
  const stackRef = useRef<HTMLDivElement>(null);
  const foodRef = useRef<HTMLDivElement>(null);
  const camRef = useRef<HTMLDivElement>(null);
  const camYRef = useRef(0); // 현재 화면상 카메라 오프셋

  // 재료가 추가되면 버거가 가운데 정렬로 인해 레이아웃상 한 칸씩 "뚝" 내려감 →
  // 이전 위치에서 새 위치로 부드럽게 미끄러지도록 애니메이션 (FLIP)
  const flipRef = useRef<HTMLDivElement>(null);
  const flipYRef = useRef(0); // 현재 화면상 FLIP 오프셋 (연타 시 이어서 움직이도록)
  const prevBottomRef = useRef<number | null>(null);
  const prevCountRef = useRef(0);
  const cancelCamRef = useRef<(() => void) | null>(null);
  const cancelFlipRef = useRef<(() => void) | null>(null);
  const cancelDropsRef = useRef(new Set<() => void>());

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
    const stack = stackRef.current;
    const food = foodRef.current;
    const cam = camRef.current;
    const flip = flipRef.current;
    if (!stack || !food || !cam || !flip) return;

    const setCam = (y: number) => {
      camYRef.current = y;
      cam.style.transform = `translateY(${y}px)`;
    };
    const setFlip = (y: number) => {
      flipYRef.current = y;
      flip.style.transform = y ? `translateY(${y}px)` : '';
    };

    // transform 영향을 받지 않는 레이아웃 값으로 측정
    const bottom = cam.offsetTop + cam.offsetHeight; // 버거 하단(아래 번) 위치
    const targetCam = calcCameraY(stack.clientHeight, food.scrollHeight);
    const prevBottom = prevBottomRef.current;
    const count = displayIngredients.length;
    const prevCount = prevCountRef.current;
    prevBottomRef.current = bottom;
    prevCountRef.current = count;

    cancelCamRef.current?.();
    cancelFlipRef.current?.();

    // 재료가 늘었을 때만 모션 (제출/초기화 시에는 제출 애니메이션이 따로 있으므로 즉시 반영)
    if (prevBottom === null || isSubmitting || count <= prevCount) {
      setFlip(0);
      setCam(targetCam);
      return;
    }

    // 1) 카메라: 현재 위치 → 목표 위치
    const fromCam = camYRef.current;
    if (Math.abs(targetCam - fromCam) >= 0.5) {
      cancelCamRef.current = tween(CAMERA_MS, (p) => setCam(fromCam + (targetCam - fromCam) * p));
    } else {
      setCam(targetCam);
    }

    // 2) 아래 번: 직전 화면 위치(진행 중이던 모션 포함)에서 새 위치로
    const fromFlip = prevBottom - bottom + flipYRef.current;
    if (Math.abs(fromFlip) >= 0.5) {
      cancelFlipRef.current = tween(SETTLE_MS, (p) => setFlip(fromFlip * (1 - p)));
    } else {
      setFlip(0);
    }

    // 3) 새 재료: 위에서 떨어지며 나타남
    const layers = food.querySelectorAll<HTMLElement>('.ingredient-layer');
    const added = layers[count - 1];
    if (added) {
      const drops = cancelDropsRef.current;
      const cancel = tween(
        DROP_MS,
        (p) => {
          added.style.transform = p < 1 ? `translateY(${DROP_FROM_PX * (1 - p)}px)` : '';
          added.style.opacity = p < 1 ? String(p) : '';
        },
        () => drops.delete(cancel),
      );
      drops.add(cancel);
    }
  }, [displayIngredients, isSubmitting]);

  useEffect(() => {
    preloadIngredientImages();
  }, []);

  // 언마운트 시 진행 중인 모션 정리
  useEffect(() => {
    const drops = cancelDropsRef.current;
    return () => {
      cancelCamRef.current?.();
      cancelFlipRef.current?.();
      drops.forEach((c) => c());
      drops.clear();
    };
  }, []);

  return (
    <div className={`burger-stack${isGameOver ? ' burger-stack--hidden' : ''}`} ref={stackRef}>
      {/* ── 카메라 래퍼: translateY로 버거 상단을 따라감 ── */}
      <div ref={camRef} className="burger-camera">
        {/* ── 재료 추가 시 아래 번이 부드럽게 내려가도록 하는 래퍼 ── */}
        <div ref={flipRef} className="burger-flip">
        {/* ── 음식 레이어 (제출 시 통째로 애니메이션) ── */}
        <div ref={foodRef} className={`burger-food${isSubmitting ? ' burger-food--submitting' : ''}`}>
          {/* 아래 번 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={BUN_BOTTOM_IMAGE.src}
            width={BUN_BOTTOM_IMAGE.width}
            height={BUN_BOTTOM_IMAGE.height}
            alt="bun-bottom"
            className={`burger-bun${freshBun ? ' burger-bun--fresh' : ''}`}
          />

          {/* 재료 레이어 (아래→위, column-reverse로 쌓임) */}
          {displayIngredients.map((ing, i) => (
            <div key={i} className={`ingredient-layer ingredient-layer--${ing}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={INGREDIENT_IMAGE[ing].src}
                width={INGREDIENT_IMAGE[ing].width}
                height={INGREDIENT_IMAGE[ing].height}
                alt={ing}
              />
            </div>
          ))}

          {/* 완성 시 위 번 (food 레이어와 함께 애니메이션) */}
          {isSubmitting && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={BUN_TOP_IMAGE.src}
              width={BUN_TOP_IMAGE.width}
              height={BUN_TOP_IMAGE.height}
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
