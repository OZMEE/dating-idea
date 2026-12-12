import type { ServerClock } from './api';
import type { Battle } from './types';

const MAX_BATTLE_DURATION_MS = 30_000;

export interface BattleWindow {
  key: string;
  observedAt: number;
  expiresAt: number;
  source: 'estimated' | 'server';
}

export function battleWindow(
  battle: Battle | null,
  clock?: ServerClock,
  previous?: BattleWindow,
  now = performance.now(),
): BattleWindow | undefined {
  if (!battle) return undefined;
  const endsAt = Date.parse(battle.ends_at);
  const key = `${battle.round}:${endsAt}`;
  const current = previous?.key === key ? previous : undefined;
  const observedAt = current?.observedAt ?? now;
  const source = clock ? 'server' : 'estimated';
  // Без Date учитываем абсолютный срок по часам устройства. Повторный снимок не продлевает оценку.
  const expiresAt = clock
    ? clock.receivedAt + endsAt - clock.time
    : (current?.expiresAt ?? observedAt + Math.min(MAX_BATTLE_DURATION_MS, endsAt - Date.now()));
  // Уточнение может открыть только окно, ранее закрытое по оценке клиента.
  if (current && current.expiresAt <= now && (current.source === 'server' || source === 'estimated')) {
    return current;
  }
  if (current?.expiresAt === expiresAt && current.source === source) return current;
  return { key, observedAt, expiresAt, source };
}

export function battleTimeRemaining(window: BattleWindow, now = performance.now()) {
  return window.expiresAt - now;
}
