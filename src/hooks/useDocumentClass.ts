'use client';

import { useEffect } from 'react';

// 페이지가 떠 있는 동안 <html>에 클래스를 붙인다.
// (CSS :has()로 처리하면 Safari에서 요소가 추가될 때마다 문서 전체 스타일을 다시 계산할 수 있어 대신 사용)
export function useDocumentClass(className: string) {
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add(className);
    return () => root.classList.remove(className);
  }, [className]);
}
