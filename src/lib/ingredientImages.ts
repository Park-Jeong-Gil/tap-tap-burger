import type { Ingredient } from '@/types';

// 재료/번 이미지 경로 + 실제 픽셀 크기
// <img>에 width/height를 함께 주면 이미지가 로드·디코딩되기 전에도 정확한 비율로 자리를 잡는다.
// (iOS Safari는 캐시된 이미지라도 새로 넣은 <img>의 크기를 한 프레임 늦게 알아서,
//  그 사이 재료 높이가 0으로 계산돼 버거가 위아래로 "팔딱"였음)
export interface ImageInfo {
  src: string;
  width: number;
  height: number;
}

export const INGREDIENT_IMAGE: Record<Ingredient, ImageInfo> = {
  patty: { src: '/ingredient/patty.png', width: 309, height: 161 },
  cheese: { src: '/ingredient/cheese.png', width: 309, height: 157 },
  veggie: { src: '/ingredient/vegetable.png', width: 309, height: 175 },
  sauce: { src: '/ingredient/sauce.png', width: 309, height: 144 },
  onion: { src: '/ingredient/onion.png', width: 309, height: 151 },
  tomato: { src: '/ingredient/tomato.png', width: 310, height: 149 },
};

export const BUN_BOTTOM_IMAGE: ImageInfo = { src: '/ingredient/bun_bottom.png', width: 310, height: 165 };
export const BUN_TOP_IMAGE: ImageInfo = { src: '/ingredient/bun_top.png', width: 309, height: 204 };

// 게임 화면 진입 시 모든 재료 이미지를 미리 디코딩 (첫 쌓기부터 바로 그려지도록)
const warmed: HTMLImageElement[] = [];
export function preloadIngredientImages() {
  if (typeof window === 'undefined' || warmed.length > 0) return;
  for (const info of [...Object.values(INGREDIENT_IMAGE), BUN_BOTTOM_IMAGE, BUN_TOP_IMAGE]) {
    const img = new Image();
    img.src = info.src;
    img.decode?.().catch(() => {});
    warmed.push(img); // 참조를 유지해 디코딩된 이미지가 메모리에 남도록
  }
}
