"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/providers/LocaleProvider";
import type { Locale } from "@/lib/translations";
import { isHapticsEnabled, setHapticsEnabled, subscribeHaptics } from "@/lib/haptics";
import { isBgmEnabled, isSfxEnabled, setBgmEnabled, setSfxEnabled, subscribeSound } from "@/lib/sound";
import HapticSwitch from "@/components/ui/HapticSwitch";
import HowToPlay from "@/components/ui/HowToPlay";

interface SettingsModalProps {
  onClose: () => void;
}

const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

// 언어 선택을 쿠키에 저장 (서버 레이아웃이 이 쿠키로 언어를 결정)
function saveLocaleCookie(next: Locale) {
  document.cookie = `locale=${next}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; samesite=lax`;
}

function ToggleRow({
  label,
  on,
  onToggle,
  haptic = false,
}: {
  label: string;
  on: boolean;
  onToggle: () => void;
  haptic?: boolean;
}) {
  const { t } = useLocale();
  return (
    <button
      type="button"
      className="settings-row"
      role="switch"
      aria-checked={on}
      onClick={onToggle}
    >
      <span className="settings-row__label">{label}</span>
      <span className="settings-row__state">{on ? t.hapticsOn : t.hapticsOff}</span>
      {/* 픽셀 토글 스위치 */}
      <span className={`pixel-toggle${on ? " pixel-toggle--on" : ""}`} aria-hidden="true">
        <span className="pixel-toggle__knob" />
      </span>
      {haptic && <HapticSwitch always />}
    </button>
  );
}

// 메인 화면 설정: 소리/진동, 언어, 게임 방법
export default function SettingsModal({ onClose }: SettingsModalProps) {
  const { t, locale } = useLocale();
  const router = useRouter();
  const [showHtp, setShowHtp] = useState(false);

  const hapticsOn = useSyncExternalStore(subscribeHaptics, isHapticsEnabled, () => true);
  const sfxOn = useSyncExternalStore(subscribeSound, isSfxEnabled, () => true);
  const bgmOn = useSyncExternalStore(subscribeSound, isBgmEnabled, () => true);

  const changeLocale = (next: Locale) => {
    if (next === locale) return;
    saveLocaleCookie(next);
    router.refresh(); // 서버 레이아웃이 쿠키를 다시 읽어 화면 언어가 바뀜
  };

  if (showHtp) return <HowToPlay onClose={() => setShowHtp(false)} />;

  return (
    <div className="htp-modal" onClick={onClose}>
      <div className="htp-content settings-content" onClick={(e) => e.stopPropagation()}>
        <h2 className="htp-title">{t.settings}</h2>

        <div className="htp-section">
          <p className="htp-section__title">{t.settingsSound}</p>
          <div className="settings-list">
            <ToggleRow label={t.soundEffects} on={sfxOn} onToggle={() => setSfxEnabled(!sfxOn)} />
            <ToggleRow label={t.music} on={bgmOn} onToggle={() => setBgmEnabled(!bgmOn)} />
            <ToggleRow
              label={t.haptics}
              on={hapticsOn}
              onToggle={() => setHapticsEnabled(!hapticsOn)}
              haptic
            />
          </div>
        </div>

        <div className="htp-section">
          <p className="htp-section__title">{t.settingsLanguage}</p>
          <div className="settings-lang">
            {(
              [
                ["ko", "한국어"],
                ["en", "English"],
              ] as const
            ).map(([code, name]) => (
              <button
                key={code}
                type="button"
                className={`btn ${locale === code ? "btn--primary" : "btn--ghost"}`}
                aria-pressed={locale === code}
                onClick={() => changeLocale(code)}
              >
                {locale === code ? `✓ ${name}` : name}
              </button>
            ))}
          </div>
        </div>

        <div className="htp-section">
          <p className="htp-section__title">{t.btnHowToPlay}</p>
          <button type="button" className="btn btn--secondary" onClick={() => setShowHtp(true)}>
            {t.settingsOpenHowToPlay} ›
          </button>
        </div>

        <button className="btn btn--ghost" onClick={onClose} style={{ marginTop: "8px" }}>
          {t.close}
        </button>
      </div>
    </div>
  );
}
