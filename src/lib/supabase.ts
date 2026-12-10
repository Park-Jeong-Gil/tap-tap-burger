import { createClient } from '@supabase/supabase-js';
import { SESSION_STORAGE_KEY } from './constants';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

export const supabase = createClient(supabaseUrl, supabaseAnonKey);

type LeaderboardRow = {
  id: string;
  score: number;
  max_combo: number;
  players: { id: string; nickname: string } | null;
};

type RoomRpcResult = {
  ok: boolean;
  reason: string;
};

export type RoomInfo = {
  id: string;
  status: string;
  created_at: string;
  host_player_id: string | null;
};

function makeGuestNickname(seed: string): string {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const num = Math.abs(hash >>> 0) % 10000;
  return `player${num.toString().padStart(4, '0')}`;
}

function normalizeNicknameValue(nickname: string | null | undefined, seed: string): string {
  const trimmed = (nickname ?? '').trim();
  return trimmed.length > 0 ? trimmed : makeGuestNickname(seed);
}

// ─── 보안 RPC 공통 ────────────────────────────────────
// 쓰기는 모두 SECURITY DEFINER RPC(supabase/migrations/004_secure_rpcs.sql)로 수행하고,
// 호출자는 브라우저에만 저장된 session_id로 식별한다.
// 004가 아직 적용되지 않은 DB에서는 예전 방식(legacy)으로 동작 — 005 적용 후 legacy 경로는 제거 예정.
function getSessionId(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(SESSION_STORAGE_KEY);
}

function requireSessionId(): string {
  const sessionId = getSessionId();
  if (!sessionId) throw new Error('no_session');
  return sessionId;
}

function isMissingRpc(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === 'PGRST202' || /could not find the function/i.test(error.message ?? '');
}

function throwIfNotOk(result: RoomRpcResult | null) {
  const r = result ?? { ok: false, reason: 'unknown' };
  if (!r.ok) {
    const e = new Error(r.reason);
    (e as Error & { code?: string }).code = r.reason;
    throw e;
  }
  return r;
}

// ─── Player ───────────────────────────────────────────
export async function upsertPlayer(
  sessionId: string,
  nickname: string,
): Promise<{ id: string; nickname: string }> {
  const safeNickname = normalizeNicknameValue(nickname, sessionId);

  const { data, error } = await supabase.rpc('upsert_player', {
    p_session_id: sessionId,
    p_nickname: safeNickname,
  });
  if (!error) return data as { id: string; nickname: string };
  if (!isMissingRpc(error)) throw error;

  // legacy (004 미적용)
  const { data: legacy, error: legacyError } = await supabase
    .from('players')
    .upsert(
      { session_id: sessionId, nickname: safeNickname, updated_at: new Date().toISOString() },
      { onConflict: 'session_id' },
    )
    .select('id, nickname')
    .single();
  if (legacyError) throw legacyError;
  return legacy as { id: string; nickname: string };
}

// ─── Score (keep only best score) ─────────────────────
// 반환: 저장 전 최고 점수 (없으면 null)
export async function upsertScore(
  playerId: string,
  mode: string,
  score: number,
  maxCombo: number,
): Promise<number | null> {
  const sessionId = requireSessionId();
  const { data, error } = await supabase.rpc('submit_score', {
    p_session_id: sessionId,
    p_mode: mode,
    p_score: Math.round(score),
    p_max_combo: Math.round(maxCombo),
  });
  if (!error) return ((data as { previous: number | null } | null)?.previous ?? null);
  if (!isMissingRpc(error)) throw error;

  // legacy (004 미적용)
  const previous = await getBestScore(playerId, mode);
  const { error: legacyError } = await supabase.rpc('upsert_best_score', {
    p_player_id: playerId,
    p_mode: mode,
    p_score: score,
    p_max_combo: maxCombo,
  });
  if (legacyError) throw legacyError;
  return previous;
}

// 팀원은 서버가 방 참가자 기준으로 결정 (004 이후)
export async function upsertCoopTeamScore(
  roomId: string,
  playerAId: string,
  playerBId: string,
  score: number,
  maxCombo: number,
) {
  const sessionId = requireSessionId();
  const { error } = await supabase.rpc('submit_coop_team_score', {
    p_session_id: sessionId,
    p_room_id: roomId,
    p_score: Math.round(score),
    p_max_combo: Math.round(maxCombo),
  });
  if (!error) return;
  if (!isMissingRpc(error)) throw error;

  // legacy (004 미적용)
  const [player1Id, player2Id] = [playerAId, playerBId].sort();
  const { error: legacyError } = await supabase.rpc('upsert_coop_team_score', {
    p_room_id: roomId,
    p_player_a_id: player1Id,
    p_player_b_id: player2Id,
    p_score: score,
    p_max_combo: maxCombo,
  });
  if (legacyError) throw legacyError;
}

export async function getBestScore(playerId: string, mode: string): Promise<number | null> {
  const { data } = await supabase
    .from('scores')
    .select('score')
    .eq('player_id', playerId)
    .eq('mode', mode)
    .maybeSingle();
  return (data as { score: number } | null)?.score ?? null;
}

// ─── Leaderboard ──────────────────────────────────────
export async function getLeaderboard(mode: string, from = 0, to = 9) {
  if (mode === 'coop') {
    const { data, error } = await supabase
      .from('coop_team_scores')
      .select('id, score, max_combo, player1_id, player2_id')
      .order('score', { ascending: false })
      .order('created_at', { ascending: true }) // 동점이면 먼저 기록한 순 (내 순위 계산과 일치)
      .order('id', { ascending: true })
      .range(from, to);

    if (error) throw error;

    const teamRows = ((data ?? []) as unknown as Array<{
      id: string;
      score: number;
      max_combo: number;
      player1_id: string;
      player2_id: string;
    }>);

    // Backward compatibility:
    // legacy coop records were stored in scores(mode='coop') with single player_id only.
    if (teamRows.length === 0) {
      const { data: legacyData, error: legacyError } = await supabase
        .from('scores')
        .select('id, score, max_combo, players(id, nickname)')
        .eq('mode', 'coop')
        .order('score', { ascending: false })
        .range(from, to);

      if (legacyError) throw legacyError;

      // Legacy coop rows in `scores` don't contain teammate identity.
      // Do not render placeholder entries like "name | ?" in coop leaderboard.
      void legacyData;
      return [];
    }

    const allPlayerIds = Array.from(
      new Set(teamRows.flatMap((row) => [row.player1_id, row.player2_id]).filter(Boolean)),
    );

    const { data: players, error: playersError } = allPlayerIds.length
      ? await supabase
          .from('players')
          .select('id, nickname')
          .in('id', allPlayerIds)
      : { data: [], error: null };

    if (playersError) {
      console.error('[leaderboard] failed to load coop player nicknames', playersError);
    }

    const playerNameMap = new Map(
      ((players ?? []) as Array<{ id: string; nickname: string }>).map((player) => [
        player.id,
        player.nickname,
      ]),
    );

    const mapped = teamRows.map((row) => {
      const name1 = normalizeNicknameValue(playerNameMap.get(row.player1_id), row.player1_id);
      const name2 = normalizeNicknameValue(playerNameMap.get(row.player2_id), row.player2_id);

      return {
        id: row.id,
        score: row.score,
        max_combo: row.max_combo,
        players: {
          id: `${row.player1_id}|${row.player2_id}`,
          nickname: `${name1} | ${name2}`,
        },
      } satisfies LeaderboardRow;
    });

    return mapped;
  }

  const { data, error } = await supabase
    .from('scores')
    .select('id, score, max_combo, created_at, players(id, nickname)')
    .eq('mode', mode)
    .order('score', { ascending: false })
    .order('created_at', { ascending: true }) // 동점이면 먼저 기록한 순 (내 순위 계산과 일치)
      .order('id', { ascending: true })
    .range(from, to);

  if (error) throw error;
  const rows = ((data ?? []) as unknown as Array<{
    id: string;
    score: number;
    max_combo: number;
    players: { id: string; nickname: string } | null;
  }>).map((row) => {
    if (!row.players) return row;
    return {
      ...row,
      players: {
        ...row.players,
        nickname: normalizeNicknameValue(row.players.nickname, row.players.id),
      },
    };
  });

  return rows as unknown as LeaderboardRow[];
}

// ─── 내 순위 (리더보드 앵커용) ───────────────────────
// 리더보드 목록과 같은 정렬(점수 내림차순 → 먼저 기록한 순 → id) 기준의 위치를 계산한다.
// coop은 내가 속한 팀 중 최고 기록 기준.
export type MyLeaderboardEntry = {
  rank: number; // 1부터 시작하는 목록 위치
  score: number;
  max_combo: number;
  rowId: string; // 목록 행 id (scores.id 또는 coop_team_scores.id)
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getMyLeaderboardEntry(
  mode: string,
  playerId: string,
): Promise<MyLeaderboardEntry | null> {
  if (!UUID_RE.test(playerId)) return null;
  const isCoop = mode === 'coop';
  const table = isCoop ? 'coop_team_scores' : 'scores';

  let mineQuery = supabase.from(table).select('id, score, max_combo, created_at');
  mineQuery = isCoop
    ? mineQuery.or(`player1_id.eq.${playerId},player2_id.eq.${playerId}`)
    : mineQuery.eq('mode', mode).eq('player_id', playerId);
  const { data: mine, error } = await mineQuery
    .order('score', { ascending: false })
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!mine) return null;

  const row = mine as { id: string; score: number; max_combo: number; created_at: string };
  const countWhere = () => {
    const q = supabase.from(table).select('id', { count: 'exact', head: true });
    return isCoop ? q : q.eq('mode', mode);
  };
  const [higher, tiedEarlier, tiedSameTime] = await Promise.all([
    countWhere().gt('score', row.score),
    countWhere().eq('score', row.score).lt('created_at', row.created_at),
    countWhere().eq('score', row.score).eq('created_at', row.created_at).lt('id', row.id),
  ]);
  if (higher.error) throw higher.error;
  if (tiedEarlier.error) throw tiedEarlier.error;
  if (tiedSameTime.error) throw tiedSameTime.error;

  return {
    rank: (higher.count ?? 0) + (tiedEarlier.count ?? 0) + (tiedSameTime.count ?? 0) + 1,
    score: row.score,
    max_combo: row.max_combo,
    rowId: row.id,
  };
}

// ─── Room ─────────────────────────────────────────────
export async function createRoom(mode: string, hostPlayerId: string): Promise<{ id: string; mode: string }> {
  const sessionId = requireSessionId();
  const { data, error } = await supabase.rpc('room_create', {
    p_session_id: sessionId,
    p_mode: mode,
  });
  if (!error) return data as { id: string; mode: string };
  if (!isMissingRpc(error)) throw error;

  // legacy (004 미적용)
  const { data: room, error: roomErr } = await supabase
    .from('rooms')
    .insert({ mode, status: 'waiting' })
    .select('id, mode')
    .single();
  if (roomErr) throw roomErr;
  const { error: playerErr } = await supabase
    .from('room_players')
    .insert({ room_id: room.id, player_id: hostPlayerId, ready: false });
  if (playerErr) throw playerErr;
  return room as { id: string; mode: string };
}

export async function joinRoom(roomId: string, playerId: string) {
  const sessionId = requireSessionId();
  const { data, error } = await supabase.rpc('room_join', {
    p_session_id: sessionId,
    p_room_id: roomId,
  });
  if (!error) return throwIfNotOk(data as RoomRpcResult);
  if (!isMissingRpc(error)) throw error;

  // legacy (004 미적용)
  const { data: legacy, error: legacyError } = await supabase.rpc('join_room_if_available', {
    p_room_id: roomId,
    p_player_id: playerId,
  });
  if (legacyError) throw legacyError;
  return throwIfNotOk(legacy as RoomRpcResult);
}

export async function setPlayerReady(roomId: string, playerId: string, ready: boolean) {
  const sessionId = requireSessionId();
  const { data, error } = await supabase.rpc('room_set_ready', {
    p_session_id: sessionId,
    p_room_id: roomId,
    p_ready: ready,
  });
  if (!error) {
    throwIfNotOk(data as RoomRpcResult);
    return;
  }
  if (!isMissingRpc(error)) throw error;

  // legacy (004 미적용)
  const { error: legacyError } = await supabase
    .from('room_players')
    .update({ ready })
    .eq('room_id', roomId)
    .eq('player_id', playerId);
  if (legacyError) throw legacyError;
}

// 방 종료 (참가자만 가능 — 004 이후 서버에서 검증)
export async function finishRoom(roomId: string) {
  const sessionId = requireSessionId();
  const { error } = await supabase.rpc('room_finish', {
    p_session_id: sessionId,
    p_room_id: roomId,
  });
  if (!error) return;
  if (!isMissingRpc(error)) throw error;

  // legacy (004 미적용)
  const { error: legacyError } = await supabase
    .from('rooms')
    .update({ status: 'finished' })
    .eq('id', roomId);
  if (legacyError) throw legacyError;
}

export async function startRoom(roomId: string, playerId: string) {
  const sessionId = requireSessionId();
  const { data, error } = await supabase.rpc('room_start', {
    p_session_id: sessionId,
    p_room_id: roomId,
  });
  if (!error) return throwIfNotOk(data as RoomRpcResult);
  if (!isMissingRpc(error)) throw error;

  // legacy (004 미적용)
  const { data: legacy, error: legacyError } = await supabase.rpc('start_room_if_ready', {
    p_room_id: roomId,
    p_player_id: playerId,
  });
  if (legacyError) throw legacyError;
  return throwIfNotOk(legacy as RoomRpcResult);
}

export async function getRoomPlayers(roomId: string) {
  const { data } = await supabase
    .from('room_players')
    .select('player_id, ready, players(nickname)')
    .eq('room_id', roomId)
    .order('created_at', { ascending: true });
  if (!data) return [];
  return data.map((rp) => ({
    playerId: rp.player_id as string,
    nickname: (rp.players as unknown as { nickname: string } | null)?.nickname ?? '...',
    ready: rp.ready as boolean,
  }));
}

export async function getRoomInfo(roomId: string): Promise<RoomInfo | null> {
  const { data, error } = await supabase
    .from('rooms')
    .select('id, status, created_at, host_player_id')
    .eq('id', roomId)
    .maybeSingle();
  if (!error) return data as RoomInfo | null;

  // legacy (004 미적용: host_player_id 컬럼 없음)
  const { data: legacy } = await supabase
    .from('rooms')
    .select('id, status, created_at')
    .eq('id', roomId)
    .maybeSingle();
  return legacy ? { ...(legacy as Omit<RoomInfo, 'host_player_id'>), host_player_id: null } : null;
}

// 방 참가자 player_id 목록 (정렬됨) — 협동 모드 호스트/키 배분을 결정론적으로 계산할 때 사용
export async function getRoomMemberIds(roomId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from('room_players')
    .select('player_id')
    .eq('room_id', roomId);
  if (error) throw error;
  return Array.from(
    new Set(
      (data ?? [])
        .map((row) => row.player_id as string | null)
        .filter((id): id is string => Boolean(id)),
    ),
  ).sort();
}

// 내 참가 행이 지워졌으면(새로고침 시 leave beacon이 늦게 도착한 경우 등) 다시 참가
export async function ensureRoomMembership(roomId: string, playerId: string): Promise<void> {
  const { data } = await supabase
    .from('room_players')
    .select('player_id')
    .eq('room_id', roomId)
    .eq('player_id', playerId)
    .maybeSingle();
  if (data) return;
  await joinRoom(roomId, playerId);
}

// 대기실 나가기 (대기 중에만 효과 — 004 이후 서버에서 검증)
export async function leaveRoom(roomId: string, playerId: string) {
  const sessionId = requireSessionId();
  const { error } = await supabase.rpc('room_leave', {
    p_session_id: sessionId,
    p_room_id: roomId,
  });
  if (!error) return;
  if (!isMissingRpc(error)) throw error;

  // legacy (004 미적용)
  const { error: legacyError } = await supabase
    .from('room_players')
    .delete()
    .eq('room_id', roomId)
    .eq('player_id', playerId);
  if (legacyError) throw legacyError;
}

// 링크 미리보기(OG)용 방장 닉네임 — 서버에서 호출
export async function getRoomHostNickname(roomId: string): Promise<string> {
  const { data: room } = await supabase
    .from('rooms')
    .select('host_player_id')
    .eq('id', roomId)
    .maybeSingle();
  const hostId = (room as { host_player_id?: string | null } | null)?.host_player_id;
  if (hostId) {
    const { data: host } = await supabase.from('players').select('nickname').eq('id', hostId).maybeSingle();
    if (host?.nickname) return host.nickname as string;
  }
  const { data } = await supabase
    .from('room_players')
    .select('players(nickname)')
    .eq('room_id', roomId)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  return (data?.players as unknown as { nickname: string } | null)?.nickname ?? 'Unknown';
}

// ─── 페이지 종료 시에도 완료되는 keepalive 요청 (탭 닫기 대응) ──
function keepaliveRpc(fn: string, body: Record<string, unknown>) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return;
  fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': key,
      'Authorization': `Bearer ${key}`,
    },
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => {});
}

function keepaliveRest(path: string, method: 'PATCH' | 'DELETE', body?: unknown) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return;
  fetch(`${url}/rest/v1/${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'apikey': key,
      'Authorization': `Bearer ${key}`,
      'Prefer': 'return=minimal',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    keepalive: true,
  }).catch(() => {});
}

export function markRoomFinishedBeacon(roomId: string): void {
  const sessionId = getSessionId();
  if (sessionId) keepaliveRpc('room_finish', { p_session_id: sessionId, p_room_id: roomId });
  // legacy (004 미적용 DB용 — 005 적용 후에는 권한 없음으로 무시됨)
  keepaliveRest(`rooms?id=eq.${encodeURIComponent(roomId)}`, 'PATCH', { status: 'finished' });
}

export function leaveRoomBeacon(roomId: string, playerId: string): void {
  const sessionId = getSessionId();
  if (sessionId) keepaliveRpc('room_leave', { p_session_id: sessionId, p_room_id: roomId });
  // legacy (004 미적용 DB용 — 005 적용 후에는 권한 없음으로 무시됨)
  const roomIdEq = encodeURIComponent(`eq.${roomId}`);
  const playerIdEq = encodeURIComponent(`eq.${playerId}`);
  keepaliveRest(`room_players?room_id=${roomIdEq}&player_id=${playerIdEq}`, 'DELETE');
}
