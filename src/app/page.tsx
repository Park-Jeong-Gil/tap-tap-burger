"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { usePlayerStore } from "@/stores/playerStore";
import { useLocale } from "@/providers/LocaleProvider";
import { generateDefaultNickname } from "@/lib/gameLogic";
import HowToPlay from "@/components/ui/HowToPlay";
import { isHapticsEnabled, setHapticsEnabled, subscribeHaptics } from "@/lib/haptics";
import HapticSwitch from "@/components/ui/HapticSwitch";

export default function MainPage() {
  const router = useRouter();
  const { t } = useLocale();
  const { nickname, setNickname, initSession, saveNickname, isInitialized } =
    usePlayerStore();
  const [showHtp, setShowHtp] = useState(false);
  const [inputValue, setInputValue] = useState("");
  // 사용자가 직접 입력하기 시작했으면 서버에서 받아온 닉네임으로 덮어쓰지 않음 (첫 로딩이 느릴 때)
  const editedRef = useRef(false);
  const hapticsOn = useSyncExternalStore(subscribeHaptics, isHapticsEnabled, () => true);

  useEffect(() => {
    initSession();
    console.log(
      `
%c _____         _         _____                 _
%c|     | ___  _| | ___   |   __| ___  ___  ___ | |_  ___  ___
%c|   --|| . || . || -_|  |  |  ||  _|| .'|| . ||   || -_||  _|
%c|_____||___||___||___|  |_____||_|  |__,||  _||_|_||___||_|
%c                                         |_|
📞 010-4468-7412
📧 wjdrlf5986@naver.com
`,
      "color:#22577A",
      "color:#38A3A5",
      "color:#57CC99",
      "color:#80ED99",
      "color:#99FFED",
    );
  }, [initSession]);

  useEffect(() => {
    if (isInitialized && !editedRef.current) setInputValue(nickname);
  }, [isInitialized, nickname]);

  const handleNicknameBlur = () => {
    setNickname(inputValue);
    saveNickname();
  };

  const handleSingle = () => {
    setNickname(inputValue.trim() || generateDefaultNickname());
    router.push("/game/single");
  };

  const handleMulti = () => {
    setNickname(inputValue.trim() || generateDefaultNickname());
    router.push("/game/multi");
  };

  return (
    <main className="main-page">
      <header className="main-header">
        <h1 className="main-title">
          TAPTAP
          <br />
          BURGER
        </h1>
        {/* <p className="main-subtitle">Perfect Order</p> */}
      </header>

      <div className="main-nickname">
        <label className="main-nickname__label" htmlFor="nickname">
          {t.nickname}
        </label>
        <input
          id="nickname"
          className="input"
          value={inputValue}
          onChange={(e) => {
            editedRef.current = true;
            setInputValue(e.target.value);
          }}
          onBlur={handleNicknameBlur}
          placeholder={t.nicknamePlaceholder}
          maxLength={12}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="done"
        />
      </div>

      <nav className="main-menu">
        <button className="btn btn--primary" onClick={handleSingle}>
          {t.btnSingle}
        </button>
        <button className="btn btn--secondary" onClick={handleMulti}>
          {t.btnMulti}
        </button>
        <button
          className="btn btn--tertiary"
          onClick={() => router.push("/leaderboard")}
        >
          {t.btnLeaderboard}
        </button>
        <button
          className="btn btn--flat btn--how"
          onClick={() => setShowHtp(true)}
        >
          {t.btnHowToPlay}
        </button>
      </nav>

      {/* 진동 설정 */}
      <button
        type="button"
        className="main-haptics-toggle"
        onClick={() => setHapticsEnabled(!hapticsOn)}
        aria-pressed={hapticsOn}
      >
        {t.haptics}: <span>{hapticsOn ? t.hapticsOn : t.hapticsOff}</span>
        <HapticSwitch always />
      </button>

      {/* 푸터 */}
      <p className="main-footer">
        {/* 포트폴리오 링크 임시 제거 — 복구 시 아래 텍스트를 링크로 되돌리기:
            <a href="https://girgir.dev" target="_blank" rel="noopener noreferrer">girgir</a> */}
        © 2026 by girgir. All rights reserved.
      </p>
      {showHtp && <HowToPlay onClose={() => setShowHtp(false)} />}
    </main>
  );
}
