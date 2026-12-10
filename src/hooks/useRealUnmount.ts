'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * 컴포넌트가 "실제로" 언마운트될 때만 fn을 실행한다.
 *
 * React StrictMode(dev)는 마운트 직후 effect cleanup → 재실행을 한 번 시뮬레이션한다.
 * 이때 일반 cleanup에서 store reset / 방 나가기 등을 수행하면 마운트 중인 페이지 상태가 깨진다.
 * cleanup 실행을 다음 macrotask로 미루고, 그 사이 재마운트되었으면 건너뛴다.
 */
export function useRealUnmount(fn: () => void) {
  const fnRef = useRef(fn);
  const mountedRef = useRef(false);

  useLayoutEffect(() => {
    fnRef.current = fn;
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      setTimeout(() => {
        if (!mountedRef.current) fnRef.current();
      }, 0);
    };
  }, []);
}
