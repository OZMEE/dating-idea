import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ServerClock } from './api';
import { createStandardResultsReader, type StandardResultsReader } from './standardResultsReader';
import type { Card, RoomSummary } from './types';

export type HistoryWinner = Card | null | 'unavailable';
const MAX_ACTIVE_READS = 2;

export function useHistoryWinners(
  rooms: readonly RoomSummary[] | undefined,
  active: boolean,
  clock?: ServerClock,
  sharedReader?: StandardResultsReader,
) {
  const [reader] = useState(() => sharedReader ?? createStandardResultsReader());
  const [results, setResults] = useState(() => new Map<string, HistoryWinner>());
  const inFlight = useRef(new Map<string, AbortController>());

  const rememberWinner = useCallback((id: string, winner: Card | null) => {
    setResults((current) => new Map(current).set(id, winner));
  }, []);
  const retry = useCallback(() => {
    setResults((current) => {
      const failures = [...current].filter(([, value]) => value === 'unavailable');
      if (!failures.length) return current;
      const next = new Map(current);
      for (const [id] of failures) next.delete(id);
      return next;
    });
  }, []);
  const readClock = useEffectEvent(() => clock);

  useEffect(() => {
    if (!active) return;
    retry();
    const reads = inFlight.current;
    return () => {
      for (const controller of reads.values()) controller.abort();
      reads.clear();
    };
  }, [active, reader, retry]);

  useEffect(() => {
    if (!active) return;
    const reads = inFlight.current;
    const pending = new Set(
      rooms
        ?.filter(
          ({ id, status, winner }) => status === 'finished' && winner === undefined && !results.has(id),
        )
        .map(({ id }) => id),
    );
    // Сохраняем незавершённые чтения по ID. Повтор ошибок и обновление списка их не затрагивают.
    for (const [id, controller] of reads) {
      if (pending.has(id)) continue;
      reads.delete(id);
      controller.abort();
    }

    for (const id of pending) {
      if (reads.size >= MAX_ACTIVE_READS) break;
      if (reads.has(id)) continue;
      const controller = new AbortController();
      reads.set(id, controller);
      function settle(value: HistoryWinner) {
        if (reads.get(id) !== controller) return;
        reads.delete(id);
        setResults((current) => (current.has(id) ? current : new Map(current).set(id, value)));
      }
      void reader
        .read(id, controller.signal, () => readClock())
        .then(settle, () => settle('unavailable'));
    }
  }, [active, reader, results, rooms]);

  return { results, rememberWinner, retry };
}
