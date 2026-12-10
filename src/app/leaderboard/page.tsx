"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { getLeaderboard, getMyLeaderboardEntry, type MyLeaderboardEntry } from "@/lib/supabase";
import { usePlayerStore } from "@/stores/playerStore";
import { useLocale } from "@/providers/LocaleProvider";
import type { GameMode } from "@/types";

type TabMode = GameMode;

interface LeaderEntry {
  id: string;
  score: number;
  max_combo: number;
  players: { id: string; nickname: string } | null;
}

const PAGE_SIZE = 10;

// 같은 기록이 두 번 오더라도 한 번만 표시 (id 기준)
function appendUnique<T extends { id: string }>(prev: T[], next: T[]): T[] {
  const seen = new Set(prev.map((r) => r.id));
  return [...prev, ...next.filter((r) => !seen.has(r.id))];
}

// URL 파라미터 (게임 결과 화면 → 순위표 이동 시): ?tab=single|coop|versus&focus=me
const noopSubscribe = () => () => {};
const readUrlTab = (): TabMode | null => {
  const v = new URLSearchParams(window.location.search).get("tab");
  return v === "single" || v === "coop" || v === "versus" ? v : null;
};
const readFocusMe = () => new URLSearchParams(window.location.search).get("focus") === "me";

export default function LeaderboardPage() {
  const router = useRouter();
  const playerId = usePlayerStore((s) => s.playerId);
  const initSession = usePlayerStore((s) => s.initSession);
  const { t, locale } = useLocale();
  const urlTab = useSyncExternalStore(noopSubscribe, readUrlTab, () => null);
  const focusMe = useSyncExternalStore(noopSubscribe, readFocusMe, () => false);
  const [selectedTab, setTab] = useState<TabMode | null>(null);
  const tab: TabMode = selectedTab ?? urlTab ?? "single";
  const [rows, setRows] = useState<LeaderEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  // 불러오기 실패: 자동 재시도하지 않고 오류 + 다시 시도 버튼 표시
  const [loadError, setLoadError] = useState<"initial" | "more" | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // 내 순위 (현재 탭에 기록이 있을 때만)
  const [myEntry, setMyEntry] = useState<{ tab: TabMode; entry: MyLeaderboardEntry } | null>(null);
  const [jumping, setJumping] = useState(false);

  const sentinelRef = useRef<HTMLDivElement>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);

  // Mutable state refs — read inside callbacks to avoid stale closures
  const busyRef = useRef(false);       // true while any fetch is in-flight
  const hasMoreRef = useRef(true);
  const offsetRef = useRef(0);
  const tabRef = useRef<TabMode>(tab);
  // 탭 전환/재시도마다 증가 — 이전 요청의 늦은 응답이 현재 탭 목록을 덮어쓰지 않도록
  const requestGenRef = useRef(0);

  // loadMoreRef always points to the latest loadMore closure
  const loadMoreRef = useRef<() => void>(() => {});

  useEffect(() => { tabRef.current = tab; }, [tab]);

  // 주소로 바로 들어와도 내 기록 표시/강조가 되도록 플레이어 세션 로드
  useEffect(() => {
    initSession();
  }, [initSession]);

  // 현재 탭의 내 순위 조회 (탭을 빠르게 바꿔도 이전 탭 결과가 덮어쓰지 않도록 무시 플래그)
  useEffect(() => {
    if (!playerId) return;
    let ignore = false;
    getMyLeaderboardEntry(tab, playerId)
      .then((entry) => {
        if (!ignore) setMyEntry(entry ? { tab, entry } : null);
      })
      .catch((error) => {
        console.error("[leaderboard] failed to load my rank", { tab, error });
        if (!ignore) setMyEntry(null);
      });
    return () => {
      ignore = true;
    };
  }, [tab, playerId, reloadKey]);

  const mine = myEntry && myEntry.tab === tab ? myEntry.entry : null;

  // 내 순위 행으로 이동: 아직 안 불러온 위치면 그 위치까지 한 번에 불러온 뒤 스크롤 + 강조
  const jumpToMine = async () => {
    if (!mine || jumping) return;
    const targetIndex = mine.rank - 1;
    let fetchGen: number | null = null; // 이 함수가 목록 요청을 했을 때의 세대
    setJumping(true);
    try {
      if (offsetRef.current <= targetIndex && hasMoreRef.current) {
        while (busyRef.current) await new Promise((r) => setTimeout(r, 50));
        busyRef.current = true;
        const from = offsetRef.current;
        const to = targetIndex + PAGE_SIZE - 1;
        const gen = requestGenRef.current;
        fetchGen = gen;
        const data = await getLeaderboard(tab, from, to);
        if (gen !== requestGenRef.current) return;
        const entries = (data as unknown as LeaderEntry[]) ?? [];
        // 다음 시작 위치는 응답 즉시 갱신 (렌더 후 갱신하면 같은 구간을 중복 요청 → 다음 구간 누락)
        offsetRef.current = from + entries.length;
        setRows((prev) => appendUnique(prev, entries));
        const more = entries.length === to - from + 1;
        hasMoreRef.current = more;
        setHasMore(more);
      }
      // 렌더 반영 후 스크롤
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const el =
            document.getElementById(`lb-row-${mine.rowId}`) ??
            document.querySelectorAll<HTMLElement>(".leaderboard-row")[targetIndex];
          if (!el) return;
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          el.classList.remove("leaderboard-row--flash");
          void el.offsetWidth; // 애니메이션 재시작
          el.classList.add("leaderboard-row--flash");
          setTimeout(() => el.classList.remove("leaderboard-row--flash"), 1800);
        }),
      );
    } catch (error) {
      console.error("[leaderboard] failed to jump to my rank", { tab, error });
    } finally {
      // 탭이 바뀌었으면 새 탭의 요청 상태는 건드리지 않음
      if (fetchGen !== null && fetchGen === requestGenRef.current) busyRef.current = false;
      setJumping(false);
    }
  };

  // 결과 화면에서 "순위표에서 보기"로 들어오면 내 순위로 자동 이동 (한 번만)
  const jumpToMineRef = useRef(jumpToMine);
  useEffect(() => {
    jumpToMineRef.current = jumpToMine;
  });
  const autoJumpedRef = useRef(false);
  useEffect(() => {
    if (!focusMe || autoJumpedRef.current || !mine || loading) return;
    const id = requestAnimationFrame(() => {
      if (autoJumpedRef.current) return;
      autoJumpedRef.current = true;
      jumpToMineRef.current();
    });
    return () => cancelAnimationFrame(id);
  }, [focusMe, mine, loading]);

  // Defined each render so it captures up-to-date state/refs
  const loadMore = () => {
    if (busyRef.current || !hasMoreRef.current) return;

    const offset = offsetRef.current;
    const gen = requestGenRef.current;
    busyRef.current = true;
    setLoadingMore(true);

    getLeaderboard(tabRef.current, offset, offset + PAGE_SIZE - 1)
      .then((data) => {
        if (gen !== requestGenRef.current) return; // 이미 다른 탭으로 바뀜
        const entries = (data as unknown as LeaderEntry[]) ?? [];
        // 다음 시작 위치는 응답 즉시 갱신 (렌더 후 갱신하면 같은 구간을 중복 요청 → 다음 구간 누락)
        offsetRef.current = offset + entries.length;
        setRows((prev) => appendUnique(prev, entries));
        const more = entries.length === PAGE_SIZE;
        setHasMore(more);
        hasMoreRef.current = more;
      })
      .catch((error) => {
        if (gen !== requestGenRef.current) return;
        console.error("[leaderboard] failed to load more rows", {
          tab: tabRef.current,
          offset,
          error,
        });
        // 실패 시 자동 재시도 중단 (sentinel 재관찰로 인한 무한 요청 방지)
        hasMoreRef.current = false;
        setHasMore(false);
        setLoadError("more");
      })
      .finally(() => {
        if (gen !== requestGenRef.current) return; // 새 탭의 요청 상태는 건드리지 않음
        busyRef.current = false;
        setLoadingMore(false);

        // 더 불러올 데이터가 있고 sentinel이 여전히 뷰포트 안에 있으면 재트리거
        if (hasMoreRef.current) {
          const sentinel = sentinelRef.current;
          const obs = observerRef.current;
          if (sentinel && obs) {
            obs.unobserve(sentinel);
            obs.observe(sentinel);
          }
        }
      });
  };

  // Keep ref in sync so the observer always calls the latest function
  useEffect(() => {
    loadMoreRef.current = loadMore;
  }, [loadMore]);

  // Tab change: reset state and load first page
  useEffect(() => {
    // Reset all mutable state before new fetch
    requestGenRef.current += 1;
    const gen = requestGenRef.current;
    busyRef.current = true;
    offsetRef.current = 0;
    hasMoreRef.current = true;
    setRows([]);
    setHasMore(true);
    setLoading(true);

    getLeaderboard(tab, 0, PAGE_SIZE - 1)
      .then((data) => {
        if (gen !== requestGenRef.current) return;
        const entries = (data as unknown as LeaderEntry[]) ?? [];
        setRows(entries);
        offsetRef.current = entries.length;
        const more = entries.length === PAGE_SIZE;
        setHasMore(more);
        hasMoreRef.current = more;
      })
      .catch((error) => {
        if (gen !== requestGenRef.current) return;
        console.error("[leaderboard] failed to load rows", { tab, error });
        setRows([]);
        // 실패 시 자동 재시도 중단 (sentinel 재관찰로 인한 무한 요청 방지)
        hasMoreRef.current = false;
        setHasMore(false);
        setLoadError("initial");
      })
      .finally(() => {
        if (gen !== requestGenRef.current) return;
        busyRef.current = false;
        setLoading(false);

        // 핵심 수정: 초기 로드 완료 후 sentinel이 여전히 뷰포트 안에 있으면
        // IntersectionObserver는 교차 상태가 바뀌지 않아서 재발화하지 않는다.
        // unobserve → observe로 강제 재검사.
        const sentinel = sentinelRef.current;
        const obs = observerRef.current;
        if (sentinel && obs) {
          obs.unobserve(sentinel);
          obs.observe(sentinel);
        }
      });
  }, [tab, reloadKey]);

  const retryLoad = () => {
    if (loadError === "more") {
      setLoadError(null);
      hasMoreRef.current = true;
      setHasMore(true);
      loadMoreRef.current();
      return;
    }
    setLoadError(null);
    setReloadKey((k) => k + 1);
  };

  // IntersectionObserver — 마운트 시 한 번만 설정
  // 콜백은 loadMoreRef를 통해 항상 최신 함수를 호출
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0].isIntersecting) return;
        loadMoreRef.current();
      },
      { threshold: 0 }
    );

    observerRef.current = observer;
    observer.observe(sentinel);

    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, []);

  const tabLabel: Record<TabMode, string> = {
    single: t.tabSingle,
    coop: t.tabCoop,
    versus: t.tabVersus,
  };

  const rankClass = (i: number) =>
    i === 0
      ? "leaderboard-row--top1"
      : i === 1
        ? "leaderboard-row--top2"
        : i === 2
          ? "leaderboard-row--top3"
          : "";

  return (
    <div className="leaderboard-page">
      <div className="leaderboard-header">
        <h1>{t.leaderboardTitle}</h1>
        <button
          className="btn btn--ghost"
          onClick={() => router.push("/")}
          style={{ fontSize: "inherit" }}
        >
          {t.back}
        </button>
      </div>

      <div className="leaderboard-tabs">
        {(["single", "coop", "versus"] as TabMode[]).map((mode) => (
          <button
            key={mode}
            className={`leaderboard-tab${tab === mode ? " leaderboard-tab--active" : ""}`}
            onClick={() => {
              setLoadError(null);
              setTab(mode);
            }}
          >
            {tabLabel[mode]}
          </button>
        ))}
      </div>

      {loading && (
        <p
          style={{
            fontFamily: "Mulmaru",
            color: "#7a7a9a",
            textAlign: "center",
            marginTop: "32px",
          }}
        >
          {t.loading}
        </p>
      )}

      {!loading && (
        <div className="leaderboard-table">
          {loadError === "initial" && (
            <div className="leaderboard-error">
              <p>{t.leaderboardLoadFailed}</p>
              <button className="btn btn--ghost" onClick={retryLoad}>
                {t.retryLoad}
              </button>
            </div>
          )}
          {rows.length === 0 && loadError !== "initial" && (
            <p
              style={{
                fontFamily: "Mulmaru",
                color: "#7a7a9a",
                textAlign: "center",
                marginTop: "32px",
              }}
            >
              {t.noRecords}
            </p>
          )}
          {rows.map((row, i) => {
            const isMine = Boolean(
              playerId &&
              row.players?.id
                ?.split("|")
                .filter(Boolean)
                .includes(playerId),
            );
            return (
              <div
                key={row.id}
                id={`lb-row-${row.id}`}
                className={[
                  "leaderboard-row",
                  rankClass(i),
                  isMine ? "leaderboard-row--mine" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                <span className="leaderboard-rank">
                  {i === 0
                    ? "🥇"
                    : i === 1
                      ? "🥈"
                      : i === 2
                        ? "🥉"
                        : `#${i + 1}`}
                </span>
                <span>{row.players?.nickname ?? t.unknown}</span>
                <span>{locale === "ko" ? `${row.score.toLocaleString()}${t.scoreUnit}` : `${row.score.toLocaleString()} ${t.scoreUnit}`}</span>
                <span>{row.max_combo}x</span>
              </div>
            );
          })}
        </div>
      )}

      {/* Sentinel — 항상 DOM에 유지 */}
      <div ref={sentinelRef} style={{ height: "1px" }} />

      {loadError === "more" && (
        <div className="leaderboard-error">
          <p>{t.leaderboardLoadFailed}</p>
          <button className="btn btn--ghost" onClick={retryLoad}>
            {t.retryLoad}
          </button>
        </div>
      )}

      {loadingMore && (
        <p
          style={{
            fontFamily: "Mulmaru",
            color: "#7a7a9a",
            textAlign: "center",
            marginTop: "8px",
            paddingBottom: "16px",
          }}
        >
          {t.loading}
        </p>
      )}

      {mine && !loading && (
        <button
          type="button"
          className="leaderboard-mybar"
          onClick={jumpToMine}
          disabled={jumping}
          aria-label={t.goToMyRank}
        >
          <span className="leaderboard-mybar__label">
            {tab === "coop" ? t.myTeamRank : t.myRank}
          </span>
          <span className="leaderboard-mybar__rank">#{mine.rank.toLocaleString()}</span>
          <span className="leaderboard-mybar__score">
            {locale === "ko"
              ? `${mine.score.toLocaleString()}${t.scoreUnit}`
              : `${mine.score.toLocaleString()} ${t.scoreUnit}`}
          </span>
          <span className="leaderboard-mybar__go">{jumping ? t.loading : `${t.goToMyRank} ›`}</span>
        </button>
      )}

      {!hasMore && rows.length > 0 && !loadingMore && !loading && (
        <p
          style={{
            fontFamily: "Mulmaru",
            color: "#7a7a9a",
            textAlign: "center",
            marginTop: "8px",
            paddingBottom: "16px",
            fontSize: "12px",
          }}
        >
          —
        </p>
      )}
    </div>
  );
}
