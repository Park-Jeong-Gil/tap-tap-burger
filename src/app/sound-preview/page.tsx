"use client";

import { useState } from "react";
import type { Ingredient } from "@/types";
import { bgm, sfx, type SfxKind } from "@/lib/sound";

// 효과음 / 배경음 미리듣기 (메뉴에 노출하지 않는 확인용 페이지)
const SFX_LIST: { kind: SfxKind; label: string; detail?: Ingredient | number }[] = [
  { kind: "stack", label: "쌓기 · 패티", detail: "patty" },
  { kind: "stack", label: "쌓기 · 치즈", detail: "cheese" },
  { kind: "stack", label: "쌓기 · 야채", detail: "veggie" },
  { kind: "stack", label: "쌓기 · 소스", detail: "sauce" },
  { kind: "stack", label: "쌓기 · 양파", detail: "onion" },
  { kind: "stack", label: "쌓기 · 토마토", detail: "tomato" },
  { kind: "cancel", label: "비우기" },
  { kind: "pass", label: "주문 패스" },
  { kind: "clear", label: "완성" },
  { kind: "perfect", label: "완성 (PERFECT)" },
  { kind: "combo", label: "콤보 x1", detail: 1 },
  { kind: "combo", label: "콤보 x4", detail: 4 },
  { kind: "combo", label: "콤보 x8", detail: 8 },
  { kind: "fail", label: "오답" },
  { kind: "timeout", label: "시간 초과" },
  { kind: "feverStart", label: "피버 시작" },
  { kind: "feverStack", label: "피버 쌓기" },
  { kind: "feverWarn", label: "피버 종료 임박" },
  { kind: "feverClear", label: "피버 완성" },
  { kind: "feverMiss", label: "피버 실패" },
  { kind: "attacked", label: "공격 받음 (대전)" },
  { kind: "count", label: "카운트 3·2·1" },
  { kind: "go", label: "GO!" },
  { kind: "gameOver", label: "게임 오버" },
  { kind: "record", label: "신기록" },
];

export default function SoundPreviewPage() {
  const [playing, setPlaying] = useState<"main" | "fever" | null>(null);
  const [intensity, setIntensity] = useState(0);

  const play = (name: "main" | "fever") => {
    bgm.play(name);
    setPlaying(name);
  };
  const stop = () => {
    bgm.stop();
    setPlaying(null);
  };

  // 실제 게임처럼: 재료 4개 쌓고 완성
  const demo = () => {
    const seq: Ingredient[] = ["patty", "cheese", "veggie", "sauce"];
    seq.forEach((ing, i) => setTimeout(() => sfx("stack", ing), i * 260));
    setTimeout(() => sfx("clear"), seq.length * 260 + 120);
  };

  return (
    <main style={{ padding: "20px 16px 60px", fontFamily: "var(--font-pixel, inherit)", maxWidth: 560, margin: "0 auto" }}>
      <h1 style={{ fontSize: 22, marginBottom: 6 }}>🔊 사운드 미리듣기</h1>
      <p style={{ fontSize: 13, opacity: 0.7, marginBottom: 18 }}>
        아이폰은 무음 모드를 끄고 들어주세요.
      </p>

      <h2 style={{ fontSize: 17, margin: "8px 0" }}>배경음</h2>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
        <button className={`btn ${playing === "main" ? "btn--primary" : "btn--secondary"}`} onClick={() => play("main")}>
          메인 테마
        </button>
        <button className={`btn ${playing === "fever" ? "btn--primary" : "btn--secondary"}`} onClick={() => play("fever")}>
          피버 테마
        </button>
        <button className="btn btn--secondary" onClick={stop}>
          정지
        </button>
      </div>
      <label style={{ display: "block", fontSize: 13, margin: "12px 0 20px" }}>
        후반 템포 (게임이 진행될수록 빨라짐): {Math.round(intensity * 15)}%
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={intensity}
          onChange={(e) => {
            const v = Number(e.target.value);
            setIntensity(v);
            bgm.setIntensity(v);
          }}
          style={{ width: "100%" }}
        />
      </label>

      <h2 style={{ fontSize: 17, margin: "8px 0" }}>효과음</h2>
      <button className="btn btn--primary" style={{ width: "100%", marginBottom: 8 }} onClick={demo}>
        ▶ 재료 4개 쌓고 완성 (데모)
      </button>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        {SFX_LIST.map((item) => (
          <button
            key={`${item.kind}-${item.label}`}
            className="btn btn--secondary"
            style={{ fontSize: 14 }}
            onClick={() => sfx(item.kind, item.detail)}
          >
            {item.label}
          </button>
        ))}
      </div>
    </main>
  );
}
