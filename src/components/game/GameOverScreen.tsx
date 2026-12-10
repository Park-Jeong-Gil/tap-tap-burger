'use client';

import { useEffect, useState } from 'react';
import { sfx } from '@/lib/sound';
import { useRouter } from 'next/navigation';
import { motion } from 'framer-motion';
import { useGameStore } from '@/stores/gameStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useLocale } from '@/providers/LocaleProvider';
import { getMyLeaderboardEntry, type MyLeaderboardEntry } from '@/lib/supabase';
import { fmt } from '@/lib/translations';

const fadeUp = {
  hidden: { opacity: 0, y: 18 },
  show:   { opacity: 1, y: 0 },
};

interface GameOverScreenProps {
  versusResult?: 'win' | 'loss';
  notice?: string; // 예: 상대/파트너 연결 끊김 안내
  // 멀티 모드: 다시 하기 (새 방 생성/초대 수락)
  rematch?: {
    onRequest: () => void;
    busy: boolean;
    partnerWants: boolean;
    failed: boolean;
  };
  // 대전 모드: 나 vs 상대 기록 비교
  versusStats?: {
    me: { score: number; clearedCount: number };
    opponent: { name: string; score: number; clearedCount: number };
  };
  // 협력 모드: 팀 기록 저장이 끝났는지 (끝나면 팀 순위 조회)
  coopTeamSaved?: boolean;
}

export default function GameOverScreen({
  versusResult,
  notice,
  versusStats,
  rematch,
  coopTeamSaved = false,
}: GameOverScreenProps) {
  const { t } = useLocale();
  const router = useRouter();
  const score = useGameStore((s) => s.score);
  const maxCombo = useGameStore((s) => s.maxCombo);
  const resetGame = useGameStore((s) => s.resetGame);
  const saveScore = useGameStore((s) => s.saveScore);
  const mode = useGameStore((s) => s.mode);
  const playerId = usePlayerStore((s) => s.playerId);
  const [isNewRecord, setIsNewRecord] = useState<boolean | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  // 저장 직후 리더보드 기준 내 순위 (최고 기록 기준)
  const [myRank, setMyRank] = useState<MyLeaderboardEntry | null>(null);

  useEffect(() => {
    if (!playerId) return;

    let cancelled = false;
    const loadRank = async () => {
      try {
        const entry = await getMyLeaderboardEntry(mode, playerId);
        if (!cancelled) setMyRank(entry);
      } catch {
        // 순위 조회 실패는 조용히 무시 (점수 저장은 이미 완료)
      }
    };
    const runSave = async () => {
      const first = await saveScore(playerId);
      if (cancelled) return;

      if (first.reason === 'saved') {
        setIsNewRecord(first.isNewRecord);
        await loadRank();
        return;
      }

      if (first.reason === 'skipped_zero' || first.reason === 'skipped_coop_team_mode') {
        return;
      }

      const second = await saveScore(playerId);
      if (cancelled) return;

      if (second.reason === 'saved') {
        setIsNewRecord(second.isNewRecord);
        await loadRank();
        return;
      }

      setToastMessage(t.saveFailed);
    };

    runSave();
    return () => {
      cancelled = true;
    };
  }, [playerId, saveScore, mode, t.saveFailed]);

  // 신기록 달성 시 팡파레 (게임 오버 효과음이 끝난 뒤)
  useEffect(() => {
    if (isNewRecord !== true || versusResult === 'loss') return;
    const timer = setTimeout(() => sfx('record'), 700);
    return () => clearTimeout(timer);
  }, [isNewRecord, versusResult]);

  // 협력 모드: 팀 기록 저장이 끝나면 팀 순위 조회
  useEffect(() => {
    if (mode !== 'coop' || !coopTeamSaved || !playerId) return;
    let cancelled = false;
    getMyLeaderboardEntry('coop', playerId)
      .then((entry) => {
        if (!cancelled) setMyRank(entry);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mode, coopTeamSaved, playerId]);

  const openLeaderboard = () => {
    router.push(`/leaderboard?tab=${mode}&focus=me`);
  };

  const handleRestart = () => {
    // Single restart: reset to idle so the page's countdown flow runs again.
    resetGame();
  };

  const handleHome = () => {
    // 여기서 게임 상태를 초기화하지 않음: 페이지가 바뀌기 전에 초기화되면
    // 싱글 화면이 '다시 시작'으로 인식해 카운트다운이 잠깐 보였음.
    // 싱글은 다시 들어올 때 페이지가 직접 초기화하고, 협력/대전은 언마운트 시 정리함.
    router.push('/');
  };

  return (
    <div className="gameover-overlay">
      {/* Title */}
      <motion.h2
        className="gameover-title"
        style={versusResult === 'win' ? { color: '#F5C842' } : undefined}
        initial={{ scale: 1.6, opacity: 0, y: -20 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 420, damping: 22, delay: 0.05 }}
      >
        {versusResult === 'win' ? t.victory : versusResult === 'loss' ? t.defeat : t.gameOverTitle}
      </motion.h2>

      {/* Stats: stagger */}
      <motion.div
        className="gameover-stats"
        initial="hidden"
        animate="show"
        transition={{ staggerChildren: 0.14, delayChildren: 0.32 }}
      >
        <motion.p variants={fadeUp} transition={{ type: 'spring', stiffness: 380, damping: 24 }}>
          {t.scoreLabel} <span>{score.toLocaleString()}</span>
        </motion.p>
        <motion.p variants={fadeUp} transition={{ type: 'spring', stiffness: 380, damping: 24 }}>
          {t.maxComboLabel} <span>{maxCombo}x</span>
        </motion.p>
        {versusStats && (
          <motion.div
            variants={fadeUp}
            transition={{ type: 'spring', stiffness: 380, damping: 24 }}
            className="gameover-versus"
          >
            <p>
              {t.you} <span>{versusStats.me.score.toLocaleString()}</span>
              <small>
                {' '}
                ✓ {versusStats.me.clearedCount} {t.clearsLabel}
              </small>
            </p>
            <p>
              {versusStats.opponent.name}{' '}
              <span>{versusStats.opponent.score.toLocaleString()}</span>
              <small>
                {' '}
                ✓ {versusStats.opponent.clearedCount} {t.clearsLabel}
              </small>
            </p>
          </motion.div>
        )}
        {isNewRecord === true && versusResult !== 'loss' && (
          <motion.p
            variants={fadeUp}
            transition={{ type: 'spring', stiffness: 380, damping: 24 }}
            style={{ color: '#2E9E3E', fontSize: '0.8em' }}
          >
            {t.newRecord}
          </motion.p>
        )}
        {myRank && (
          <motion.button
            type="button"
            className="gameover-rank"
            onClick={openLeaderboard}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: 'spring', stiffness: 380, damping: 24 }}
          >
            <span className="gameover-rank__body">
              <span className="gameover-rank__main">
                <span className="gameover-rank__label">
                  {mode === 'coop' ? t.myTeamRank : t.myRank}
                </span>
                <span className="gameover-rank__value">#{myRank.rank.toLocaleString()}</span>
              </span>
              <span className="gameover-rank__divider" aria-hidden="true" />
              <span className="gameover-rank__side">
                <span className="gameover-rank__label">
                  {myRank.score !== score ? t.rankBestScore : t.rankThisScore}
                </span>
                <span className="gameover-rank__score">
                  {myRank.score.toLocaleString()}
                  {t.pointsUnit}
                </span>
              </span>
            </span>
            <span className="gameover-rank__link">
              {t.viewOnLeaderboard}
              <span className="gameover-rank__arrow" aria-hidden="true">▶</span>
            </span>
          </motion.button>
        )}
      </motion.div>

      {notice && (
        <motion.p
          className="gameover-toast"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
        >
          {notice}
        </motion.p>
      )}

      {rematch?.partnerWants && !rematch.busy && (
        <p className="gameover-rematch-hint">{t.partnerWantsRematch}</p>
      )}
      {rematch?.failed && <p className="gameover-toast">{t.rematchFailed}</p>}

      {toastMessage && (
        <motion.p
          className="gameover-toast"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
        >
          {toastMessage}
        </motion.p>
      )}

      {/* Buttons */}
      <motion.div
        className="gameover-actions"
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.35, duration: 0.25, ease: 'easeOut' }}
      >
        {mode !== 'versus' && mode !== 'coop' && (
          <button className="btn btn--primary" onClick={handleRestart}>
            {t.retry}
          </button>
        )}
        {rematch && (
          <button
            className="btn btn--primary"
            onClick={rematch.onRequest}
            disabled={rematch.busy}
          >
            {rematch.busy
              ? t.rematchPreparing
              : rematch.partnerWants
                ? t.rematchAccept
                : t.rematch}
          </button>
        )}
        <button className="btn btn--ghost" onClick={handleHome}>
          {t.mainMenu}
        </button>
      </motion.div>
    </div>
  );
}
