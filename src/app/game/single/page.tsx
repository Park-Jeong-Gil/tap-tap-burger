"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useGameStore } from "@/stores/gameStore";
import { usePlayerStore } from "@/stores/playerStore";
import { useKeyboard } from "@/hooks/useKeyboard";
import { useGameLoop } from "@/hooks/useGameLoop";
import { useDocumentClass } from "@/hooks/useDocumentClass";
import { useGameHaptics } from "@/hooks/useGameHaptics";
import { useGameSound } from "@/hooks/useGameSound";
import HpBar from "@/components/game/HpBar";
import ScoreBoard from "@/components/game/ScoreBoard";
import InputPanel from "@/components/game/InputPanel";
import GameOverScreen from "@/components/game/GameOverScreen";
import CountdownScreen from "@/components/game/CountdownScreen";
import ComboPopup from "@/components/game/ComboPopup";
import FeverResultPopup from "@/components/game/FeverResultPopup";
import JudgementPopup from "@/components/game/JudgementPopup";
import { useLocale } from "@/providers/LocaleProvider";

export default function SingleGamePage() {
  const router = useRouter();
  const { t } = useLocale();
  const status = useGameStore((s) => s.status);
  const pauseGame = useGameStore((s) => s.pauseGame);
  const resumeGame = useGameStore((s) => s.resumeGame);
  const hp = useGameStore((s) => s.hp);
  const score = useGameStore((s) => s.score);
  const startGame = useGameStore((s) => s.startGame);
  const resetGame = useGameStore((s) => s.resetGame);
  const wrongFlashCount = useGameStore((s) => s.wrongFlashCount);
  const timeoutFlashCount = useGameStore((s) => s.timeoutFlashCount);

  const [countingDown, setCountingDown] = useState(true);
  // 일시정지 후 '계속하기' → 3-2-1 카운트다운 뒤 이어서 진행
  const [resuming, setResuming] = useState(false);
  const [shaking, setShaking] = useState(false);
  const shakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 플레이어 세션 로드 — 새로고침/주소로 바로 들어와도 게임 종료 시 점수가 저장되도록
  // (GameOverScreen은 playerId가 있어야 저장. 다른 페이지를 거치지 않으면 비어 있었음)
  const initSession = usePlayerStore((s) => s.initSession);
  useEffect(() => {
    initSession();
  }, [initSession]);

  // 페이지 진입 시 이전 게임 상태 초기화 (게임오버 → 순위표 → 뒤로가기 등으로 다시 들어온 경우)
  // 화면을 그리기 전(layout effect)에 초기화하고, 그 전까지는 게임 화면을 렌더하지 않는다.
  // (이전에는 지난 판의 gameover 상태로 한 번 그려져 게임오버 화면이 잠깐 마운트되며 점수 저장이 다시 실행되고,
  //  카운트다운 딤 아래로 지난 판 HP/점수가 비쳤음)
  const [entered, setEntered] = useState(false);
  useLayoutEffect(() => {
    resetGame();
    // 의도적: 첫 페인트 전에 초기화가 끝났음을 표시해 지난 판 화면이 보이지 않게 함
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setEntered(true);
  }, [resetGame]);

  const handleCountdownComplete = useCallback(() => {
    setCountingDown(false);
    startGame("single");
    // 카운트다운 중 다른 앱으로 넘어갔으면 바로 일시정지 상태로 시작
    if (document.visibilityState === "hidden") pauseGame();
  }, [startGame, pauseGame]);

  // After gameover, resetGame() sets idle — show countdown again.
  useEffect(() => {
    if (status === "idle" && !countingDown) {
      setCountingDown(true);
    }
  }, [status, countingDown]);

  const handleResumeCountdownComplete = useCallback(() => {
    setResuming(false);
    // 다시 카운트다운하는 동안 다른 앱으로 넘어갔으면 계속 멈춰 둠
    if (document.visibilityState === "hidden") return;
    resumeGame();
  }, [resumeGame]);

  const handleRestart = () => {
    setResuming(false);
    resetGame(); // idle → 카운트다운 후 새 게임
  };

  // 다른 앱으로 전환 / 화면 꺼짐 → 자동 일시정지
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") pauseGame();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [pauseGame]);

  // ESC: 게임 중이면 일시정지, 일시정지 중이면 계속하기
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.repeat) return;
      const current = useGameStore.getState().status;
      if (current === "playing") {
        e.preventDefault();
        pauseGame();
      } else if (current === "paused" && !resuming) {
        e.preventDefault();
        setResuming(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pauseGame, resuming]);

  // Wrong answer or timeout → screen shake
  useEffect(() => {
    if (wrongFlashCount === 0) return;
    if (shakeTimer.current) clearTimeout(shakeTimer.current);
    setShaking(true);
    shakeTimer.current = setTimeout(() => setShaking(false), 400);
  }, [wrongFlashCount]);

  useEffect(() => {
    if (timeoutFlashCount === 0) return;
    if (shakeTimer.current) clearTimeout(shakeTimer.current);
    setShaking(true);
    shakeTimer.current = setTimeout(() => setShaking(false), 400);
  }, [timeoutFlashCount]);

  // 카운트다운(시작/재개) 중에는 시간이 절대 흐르지 않도록 루프를 멈춘다
  useGameLoop(entered && !countingDown && !resuming);
  useDocumentClass("is-ingame");
  useGameHaptics();
  useGameSound();
  useKeyboard({ enabled: status === "playing" });

  if (!entered) return <div className="ingame" />;

  return (
    <div className={`ingame${shaking ? " ingame--shake" : ""}`}>
      {countingDown && (
        <CountdownScreen onComplete={handleCountdownComplete} />
      )}
      {resuming && (
        <CountdownScreen key="resume" onComplete={handleResumeCountdownComplete} />
      )}
      {status === "playing" && !countingDown && (
        <button type="button" className="ingame__exit-btn" onClick={pauseGame}>
          {t.pause}
        </button>
      )}
      {status === "paused" && !resuming && (
        <div className="gameover-overlay pause-overlay">
          <h2 className="pause-overlay__title">{t.pausedTitle}</h2>
          <div className="gameover-actions">
            <button className="btn btn--primary" onClick={() => setResuming(true)}>
              {t.resume}
            </button>
            <button className="btn btn--secondary" onClick={handleRestart}>
              {t.retry}
            </button>
            <button className="btn btn--ghost" onClick={() => router.push("/")}>
              {t.mainMenu}
            </button>
          </div>
        </div>
      )}
      <JudgementPopup />
      <ComboPopup />
      <FeverResultPopup />
      <div className="top-display">
        <HpBar hp={hp} />
        <ScoreBoard score={score} />
      </div>
      <InputPanel />
      {status === "gameover" && <GameOverScreen />}
    </div>
  );
}
