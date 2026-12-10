-- ──────────────────────────────────────────────────────
-- 004: 보안 강화 1단계 (추가만 함 — 기존 클라이언트와 호환)
--
-- 적용 순서:
--   1) 이 파일(004) 적용
--   2) 새 프론트엔드 배포
--   3) 005_lockdown.sql 적용 (기존 직접 쓰기 경로 차단)
--
-- 원칙:
--   - 모든 쓰기는 SECURITY DEFINER RPC로만 수행
--   - 호출자는 player_id가 아니라 session_id(브라우저에만 저장된 비밀값)로 식별
--     → 005에서 players.session_id 컬럼 조회 권한을 막아 다른 사람의 session_id를 알 수 없게 함
--   - 방 관련 동작은 참가자/방장 여부를 서버에서 검증
-- ──────────────────────────────────────────────────────

-- 방장 식별 (방장만 게임 시작 가능)
ALTER TABLE public.rooms
  ADD COLUMN IF NOT EXISTS host_player_id UUID REFERENCES public.players(id) ON DELETE SET NULL;

-- 점수 상한 (클라이언트 시뮬레이션이라 완전한 검증은 불가 — 비정상 값만 차단)
-- 클리어당 최대 500점, 피버 스택당 50점 기준으로 충분히 큰 값
-- (함수 내부 상수로 사용)

-- ─── 내부 헬퍼: session_id → player_id ───────────────
CREATE OR REPLACE FUNCTION public._player_for_session(p_session_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id FROM public.players WHERE session_id = p_session_id
$$;

REVOKE ALL ON FUNCTION public._player_for_session(UUID) FROM PUBLIC, anon, authenticated;

-- ─── 플레이어 등록/닉네임 변경 ───────────────────────
CREATE OR REPLACE FUNCTION public.upsert_player(p_session_id UUID, p_nickname TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_nick TEXT := left(btrim(coalesce(p_nickname, '')), 20);
  v_id UUID;
  v_saved_nick TEXT;
BEGIN
  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'session_required';
  END IF;

  INSERT INTO public.players AS pl (session_id, nickname, updated_at)
  VALUES (p_session_id, CASE WHEN v_nick = '' THEN 'player' ELSE v_nick END, NOW())
  ON CONFLICT (session_id) DO UPDATE
    SET nickname = CASE WHEN v_nick = '' THEN pl.nickname ELSE v_nick END,
        updated_at = NOW()
  RETURNING pl.id, pl.nickname INTO v_id, v_saved_nick;

  RETURN jsonb_build_object('id', v_id, 'nickname', v_saved_nick);
END;
$$;

-- ─── 개인 최고 점수 저장 (single / versus) ───────────
-- 반환: { previous: 이전 최고 점수 | null }
CREATE OR REPLACE FUNCTION public.submit_score(
  p_session_id UUID,
  p_mode TEXT,
  p_score INTEGER,
  p_max_combo INTEGER
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_player UUID := public._player_for_session(p_session_id);
  v_prev INTEGER;
BEGIN
  IF v_player IS NULL THEN
    RAISE EXCEPTION 'unknown_session';
  END IF;
  IF p_mode NOT IN ('single', 'versus') THEN
    RAISE EXCEPTION 'invalid_mode';
  END IF;
  IF p_score IS NULL OR p_score < 0 OR p_score > 1000000
     OR p_max_combo IS NULL OR p_max_combo < 0 OR p_max_combo > 10000 THEN
    RAISE EXCEPTION 'invalid_score';
  END IF;

  SELECT score INTO v_prev
  FROM public.scores
  WHERE player_id = v_player AND mode = p_mode;

  INSERT INTO public.scores (player_id, mode, score, max_combo)
  VALUES (v_player, p_mode, p_score, p_max_combo)
  ON CONFLICT (player_id, mode)
  DO UPDATE SET
    score     = GREATEST(scores.score,     EXCLUDED.score),
    max_combo = GREATEST(scores.max_combo, EXCLUDED.max_combo);

  RETURN jsonb_build_object('previous', v_prev);
END;
$$;

-- ─── 협동 팀 점수 저장 ──────────────────────────────
-- 팀원은 클라이언트가 보낸 값이 아니라 방 참가자 기준으로 서버가 결정
CREATE OR REPLACE FUNCTION public.submit_coop_team_score(
  p_session_id UUID,
  p_room_id UUID,
  p_score INTEGER,
  p_max_combo INTEGER
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_player UUID := public._player_for_session(p_session_id);
  v_room public.rooms%ROWTYPE;
  v_members UUID[];
BEGIN
  IF v_player IS NULL THEN
    RAISE EXCEPTION 'unknown_session';
  END IF;
  IF p_score IS NULL OR p_score < 0 OR p_score > 1000000
     OR p_max_combo IS NULL OR p_max_combo < 0 OR p_max_combo > 10000 THEN
    RAISE EXCEPTION 'invalid_score';
  END IF;

  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id;
  IF NOT FOUND OR v_room.mode <> 'coop' OR v_room.status = 'waiting' THEN
    RAISE EXCEPTION 'invalid_room';
  END IF;

  SELECT array_agg(player_id ORDER BY player_id) INTO v_members
  FROM public.room_players
  WHERE room_id = p_room_id;

  IF v_members IS NULL OR array_length(v_members, 1) <> 2 OR NOT (v_player = ANY (v_members)) THEN
    RAISE EXCEPTION 'not_member';
  END IF;

  INSERT INTO public.coop_team_scores (room_id, player1_id, player2_id, score, max_combo)
  VALUES (p_room_id, v_members[1], v_members[2], p_score, p_max_combo)
  ON CONFLICT (player1_id, player2_id)
  DO UPDATE SET
    room_id = EXCLUDED.room_id,
    score = GREATEST(public.coop_team_scores.score, EXCLUDED.score),
    max_combo = GREATEST(public.coop_team_scores.max_combo, EXCLUDED.max_combo),
    updated_at = NOW();

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- ─── 방 생성 (생성자 = 방장, 자동 참가) ───────────────
CREATE OR REPLACE FUNCTION public.room_create(p_session_id UUID, p_mode TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_player UUID := public._player_for_session(p_session_id);
  v_room_id UUID;
BEGIN
  IF v_player IS NULL THEN
    RAISE EXCEPTION 'unknown_session';
  END IF;
  IF p_mode NOT IN ('coop', 'versus') THEN
    RAISE EXCEPTION 'invalid_mode';
  END IF;

  INSERT INTO public.rooms (mode, status, host_player_id)
  VALUES (p_mode, 'waiting', v_player)
  RETURNING id INTO v_room_id;

  INSERT INTO public.room_players (room_id, player_id, ready)
  VALUES (v_room_id, v_player, false);

  RETURN jsonb_build_object('id', v_room_id, 'mode', p_mode, 'host_player_id', v_player);
END;
$$;

-- ─── 방 참가 (대기 중 + 10분 이내 + 최대 2명) ─────────
CREATE OR REPLACE FUNCTION public.room_join(p_session_id UUID, p_room_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_player UUID := public._player_for_session(p_session_id);
  v_room public.rooms%ROWTYPE;
  v_count INTEGER;
BEGIN
  IF v_player IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unknown_session');
  END IF;

  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_waiting');
  END IF;
  IF v_room.created_at < (NOW() - INTERVAL '10 minutes') THEN
    UPDATE public.rooms SET status = 'finished' WHERE id = p_room_id AND status = 'waiting';
    RETURN jsonb_build_object('ok', false, 'reason', 'expired');
  END IF;

  IF EXISTS (SELECT 1 FROM public.room_players WHERE room_id = p_room_id AND player_id = v_player) THEN
    RETURN jsonb_build_object('ok', true, 'reason', 'already_joined');
  END IF;

  SELECT COUNT(*) INTO v_count FROM public.room_players WHERE room_id = p_room_id;
  IF v_count >= 2 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'room_full');
  END IF;

  INSERT INTO public.room_players (room_id, player_id, ready) VALUES (p_room_id, v_player, false);
  RETURN jsonb_build_object('ok', true, 'reason', 'joined');
END;
$$;

-- ─── 준비 상태 변경 (대기 중에만) ────────────────────
CREATE OR REPLACE FUNCTION public.room_set_ready(p_session_id UUID, p_room_id UUID, p_ready BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_player UUID := public._player_for_session(p_session_id);
BEGIN
  IF v_player IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unknown_session');
  END IF;

  UPDATE public.room_players rp
  SET ready = coalesce(p_ready, false)
  FROM public.rooms r
  WHERE rp.room_id = p_room_id
    AND rp.player_id = v_player
    AND r.id = rp.room_id
    AND r.status = 'waiting';

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_member');
  END IF;
  RETURN jsonb_build_object('ok', true, 'reason', 'updated');
END;
$$;

-- ─── 게임 시작 (방장만, 2명 모두 준비) ───────────────
CREATE OR REPLACE FUNCTION public.room_start(p_session_id UUID, p_room_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_player UUID := public._player_for_session(p_session_id);
  v_room public.rooms%ROWTYPE;
  v_count INTEGER;
  v_ready INTEGER;
BEGIN
  IF v_player IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unknown_session');
  END IF;

  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_waiting');
  END IF;
  IF v_room.created_at < (NOW() - INTERVAL '10 minutes') THEN
    UPDATE public.rooms SET status = 'finished' WHERE id = p_room_id AND status = 'waiting';
    RETURN jsonb_build_object('ok', false, 'reason', 'expired');
  END IF;
  -- 방장 정보가 없는 예전 방은 참가자 누구나 시작 가능
  IF v_room.host_player_id IS NOT NULL AND v_room.host_player_id <> v_player THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_host');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.room_players WHERE room_id = p_room_id AND player_id = v_player) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_member');
  END IF;

  SELECT COUNT(*), COUNT(*) FILTER (WHERE ready)
  INTO v_count, v_ready
  FROM public.room_players WHERE room_id = p_room_id;

  IF v_count <> 2 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_full');
  END IF;
  IF v_ready <> 2 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_ready');
  END IF;

  UPDATE public.rooms SET status = 'playing' WHERE id = p_room_id AND status = 'waiting';
  RETURN jsonb_build_object('ok', true, 'reason', 'started');
END;
$$;

-- ─── 대기실 나가기 (대기 중에만 — 시작 후에는 팀 점수 저장을 위해 참가 기록 유지) ──
CREATE OR REPLACE FUNCTION public.room_leave(p_session_id UUID, p_room_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_player UUID := public._player_for_session(p_session_id);
BEGIN
  IF v_player IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unknown_session');
  END IF;

  DELETE FROM public.room_players rp
  USING public.rooms r
  WHERE rp.room_id = p_room_id
    AND rp.player_id = v_player
    AND r.id = rp.room_id
    AND r.status = 'waiting';

  RETURN jsonb_build_object('ok', true, 'reason', 'left');
END;
$$;

-- ─── 방 종료 (참가자만) ─────────────────────────────
CREATE OR REPLACE FUNCTION public.room_finish(p_session_id UUID, p_room_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_player UUID := public._player_for_session(p_session_id);
BEGIN
  IF v_player IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unknown_session');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.room_players WHERE room_id = p_room_id AND player_id = v_player) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_member');
  END IF;

  UPDATE public.rooms SET status = 'finished' WHERE id = p_room_id AND status <> 'finished';
  RETURN jsonb_build_object('ok', true, 'reason', 'finished');
END;
$$;

-- ─── 실행 권한 ─────────────────────────────────────
REVOKE ALL ON FUNCTION public.upsert_player(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_score(UUID, TEXT, INTEGER, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_coop_team_score(UUID, UUID, INTEGER, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.room_create(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.room_join(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.room_set_ready(UUID, UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.room_start(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.room_leave(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.room_finish(UUID, UUID) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.upsert_player(UUID, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_score(UUID, TEXT, INTEGER, INTEGER) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_coop_team_score(UUID, UUID, INTEGER, INTEGER) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.room_create(UUID, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.room_join(UUID, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.room_set_ready(UUID, UUID, BOOLEAN) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.room_start(UUID, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.room_leave(UUID, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.room_finish(UUID, UUID) TO anon, authenticated;
