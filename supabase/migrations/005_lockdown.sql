-- ──────────────────────────────────────────────────────
-- 005: 보안 강화 2단계 — 직접 쓰기 차단
--
-- ⚠️ 반드시 004 적용 + 새 프론트엔드 배포 "이후"에 적용하세요.
--    (이전 버전 클라이언트는 테이블에 직접 쓰기 때문에 이 파일 적용 후 동작하지 않습니다)
--
-- 효과:
--   - players / scores / coop_team_scores / rooms / room_players: 조회만 허용, 쓰기는 004의 RPC로만
--   - players.session_id 조회 차단 → 다른 사람의 session_id로 계정을 가로챌 수 없음
--   - player_id만 받던 예전 RPC 실행 권한 회수 (임의 점수 기록 / 남의 이름으로 참가 방지)
-- ──────────────────────────────────────────────────────

-- ─── players ───────────────────────────────────────
DROP POLICY IF EXISTS "players_insert_own" ON public.players;
DROP POLICY IF EXISTS "players_update_own" ON public.players;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.players FROM anon, authenticated;
-- session_id는 비밀값이므로 컬럼 단위로 조회 허용
REVOKE SELECT ON public.players FROM anon, authenticated;
GRANT SELECT (id, nickname, created_at, updated_at) ON public.players TO anon, authenticated;

-- ─── scores ────────────────────────────────────────
DROP POLICY IF EXISTS "scores_insert_all" ON public.scores;
DROP POLICY IF EXISTS "scores_update_all" ON public.scores;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.scores FROM anon, authenticated;

-- ─── coop_team_scores ──────────────────────────────
DROP POLICY IF EXISTS "coop_team_scores_insert_all" ON public.coop_team_scores;
DROP POLICY IF EXISTS "coop_team_scores_update_all" ON public.coop_team_scores;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.coop_team_scores FROM anon, authenticated;

-- ─── rooms ─────────────────────────────────────────
DROP POLICY IF EXISTS "rooms_all" ON public.rooms;
DROP POLICY IF EXISTS "rooms_select_all" ON public.rooms;
CREATE POLICY "rooms_select_all" ON public.rooms FOR SELECT USING (true);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.rooms FROM anon, authenticated;

-- ─── room_players ──────────────────────────────────
DROP POLICY IF EXISTS "room_players_all" ON public.room_players;
DROP POLICY IF EXISTS "room_players_select_all" ON public.room_players;
CREATE POLICY "room_players_select_all" ON public.room_players FOR SELECT USING (true);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.room_players FROM anon, authenticated;

-- ─── 예전 RPC (player_id를 그대로 신뢰) 실행 권한 회수 ──
REVOKE EXECUTE ON FUNCTION public.upsert_best_score(UUID, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.upsert_coop_team_score(UUID, UUID, UUID, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.join_room_if_available(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.start_room_if_ready(UUID, UUID) FROM PUBLIC, anon, authenticated;
