'use client';

import { useLocale } from '@/providers/LocaleProvider';

interface ScoreBoardProps {
  score: number;
}

export default function ScoreBoard({ score }: ScoreBoardProps) {
  const { t } = useLocale();
  return (
    <div className="ingame__score">
      <p className="score-display">
        {t.scoreLabel} <span key={score} className="score-display__value">{score.toLocaleString()}</span>
      </p>
    </div>
  );
}
