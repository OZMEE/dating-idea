import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { readRetryDelay } from './api';
import { battleTimeRemaining, type BattleWindow } from './battleTiming';
import { scheduleDeadline } from './dates';
import type { RefreshGameRoom } from './useGameRoom';

const ROUND_REFRESH_ATTEMPTS = 3;
const ROUND_REFRESH_DELAY_MS = 1_000;
export type BattleRecoveryStatus = 'checking' | 'unresolved';

export function useBattleRecovery(window: BattleWindow | undefined, refreshRoom: RefreshGameRoom) {
  const [recovery, setRecovery] = useState<{ roundKey: string; status: BattleRecoveryStatus }>();
  const reschedule = useRef<() => void>(undefined);
  const roundKey = window?.key;
  const expiresAt = window?.expiresAt;
  const timeRemaining = useEffectEvent(() => (window ? battleTimeRemaining(window) : 0));

  useEffect(() => {
    if (!roundKey) return;
    const activeRound = roundKey;
    let active = true;
    let checking = false;
    let cycle = 0;
    let attempts = 0;
    let cancelRetry: (() => void) | undefined;
    let cancelDeadline: (() => void) | undefined;

    async function readResult() {
      const readCycle = cycle;
      if (!checking) {
        checking = true;
        setRecovery({ roundKey: activeRound, status: 'checking' });
      }
      let attempted = true;
      let delay = ROUND_REFRESH_DELAY_MS;
      try {
        const result = await refreshRoom();
        if (result.status === 'cancelled' || result.status === 'unavailable') return;
        if (result.status === 'limited') {
          // Отложенное чтение не расходует попытку, поскольку запрос ещё не отправлялся.
          attempted = false;
          delay = Math.max(delay, result.retryAt - performance.now());
        }
      } catch (error) {
        delay = readRetryDelay(error, delay);
      }
      if (!active || readCycle !== cycle) return;
      if (attempted) attempts++;
      if (attempts < ROUND_REFRESH_ATTEMPTS) {
        const nextRead = performance.now() + delay;
        cancelRetry = scheduleDeadline(
          () => nextRead - performance.now(),
          () => void readResult(),
        );
      } else {
        setRecovery({ roundKey: activeRound, status: 'unresolved' });
      }
    }

    reschedule.current = () => {
      if (checking) {
        if (timeRemaining() <= 0) return;
        // Серверная отметка уточнила оценку клиента. Возвращаем голосование до фактического срока.
        cycle++;
        checking = false;
        attempts = 0;
        cancelRetry?.();
        setRecovery(undefined);
      }
      cancelDeadline?.();
      cancelDeadline = scheduleDeadline(
        () => timeRemaining(),
        () => void readResult(),
      );
    };
    reschedule.current();
    return () => {
      active = false;
      reschedule.current = undefined;
      cancelDeadline?.();
      cancelRetry?.();
    };
  }, [refreshRoom, roundKey]);

  useEffect(() => {
    reschedule.current?.();
  }, [expiresAt]);

  return recovery && recovery.roundKey === roundKey ? recovery.status : undefined;
}
