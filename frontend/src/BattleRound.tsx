import { Check, Swords } from 'lucide-react';
import { useEffect, useState } from 'react';
import { battleTimeRemaining, type BattleWindow } from './battleTiming';
import type { Battle } from './types';
import { CardImage } from './ui';

export function BattleRound({
  battle,
  window,
  busy,
  onChoice,
}: {
  battle: Battle;
  window: BattleWindow;
  busy: boolean;
  onChoice: (round: number, card: Battle['pair'][number]) => void;
}) {
  const [monotonicTime, setMonotonicTime] = useState(() => performance.now());
  // При смене раунда следующий тик ещё не наступил. Предел шкалы берём от первого снимка раунда.
  const time = Math.max(
    0,
    Math.ceil(battleTimeRemaining(window, Math.max(window.observedAt, monotonicTime)) / 1_000),
  );
  const duration = Math.max(1, Math.ceil(battleTimeRemaining(window, window.observedAt) / 1_000));
  const counting = time > 0;
  const choiceUnavailable = busy || Boolean(battle.choice) || time === 0;

  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setMonotonicTime(performance.now()), 250);
    return () => clearInterval(timer);
  }, [counting]);

  function choose(card: Battle['pair'][number]) {
    // Проверяем тот же дедлайн и между обновлениями счётчика.
    if (!busy && !battle.choice && battleTimeRemaining(window) > 0) {
      onChoice(battle.round, card);
    }
  }

  return (
    <section className="panel battle-panel" aria-labelledby="battle-title">
      <div className="battle-heading">
        <div>
          <span className="section-icon cinema">
            <Swords size={24} />
          </span>
          <h2 id="battle-title">Царь горы</h2>
        </div>
        <strong className="battle-time">{time} с</strong>
      </div>
      <progress className="progress-meter" value={time} max={duration} aria-label="Время раунда" />
      <p className="subtle" role="status">
        {battle.choice
          ? 'Голос принят. Ждём остальных.'
          : time === 0
            ? 'Время раунда вышло. Ждём результата.'
            : 'Раунд ' + battle.round + ' · Выберите один из двух вариантов.'}
      </p>
      <div className="battle-grid">
        {/* Две позиции выбора сохраняются между раундами, поэтому фокус остаётся на кнопке. */}
        {battle.pair.map((card, index) => (
          <button
            key={index}
            className={'battle-card ' + (battle.choice === card.id ? 'selected' : '')}
            aria-disabled={choiceUnavailable}
            onClick={() => choose(card)}
          >
            <CardImage card={card} />
            <strong>{card.title}</strong>
            {battle.choice === card.id && <Check size={20} />}
          </button>
        ))}
      </div>
    </section>
  );
}
