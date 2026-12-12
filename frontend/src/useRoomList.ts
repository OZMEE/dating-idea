import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readRetryNotBefore, type ServerClock } from './api';
import { scheduleDeadline, waitForDeadline } from './dates';
import { retainRoomResult } from './roomResult';
import { roomsApi } from './rooms';
import type { GameRoomSummary, Room } from './types';
import { useResource } from './useResource';
import { useReadRetry } from './useReadRetry';

interface FinishedRoom {
  finishedAt: string | null;
  game?: GameRoomSummary;
  snapshot?: Room;
}

function rememberGameResult(
  rooms: Map<string, FinishedRoom>,
  incoming: GameRoomSummary,
  snapshot?: Room,
) {
  const previous = rooms.get(incoming.id);
  const known = previous?.game;
  // Сводка и экран комнаты могут получить итог в разном порядке. Сверяем ревизию и дополняем результат.
  const result =
    known && known.revision > incoming.revision
      ? retainRoomResult(known, incoming)
      : known
        ? retainRoomResult(incoming, known)
        : incoming;
  const full = previous?.snapshot;
  rooms.set(incoming.id, {
    finishedAt: result.finished_at,
    game: result,
    snapshot: snapshot && (!full || snapshot.revision >= full.revision) ? snapshot : full,
  });
}

export function useRoomList(active: boolean, reconcileTitle?: (id: string, title: string) => string) {
  const clock = useRef<ServerClock>(undefined);
  const retryNotBefore = useRef(0);
  const [revalidationPending, setRevalidationPending] = useState(false);
  const [finishedRooms, setFinishedRooms] = useState(() => new Map<string, FinishedRoom>());
  const load = useCallback(
    async (signal: AbortSignal) => {
      // Пауза сервера действует и при повторном входе в раздел. При уходе отменяем ожидание.
      await waitForDeadline(() => retryNotBefore.current - performance.now(), signal);
      signal.throwIfAborted();
      setRevalidationPending(false);
      try {
        const list = await roomsApi.list(signal, { previousClock: clock.current });
        signal.throwIfAborted();
        clock.current = list.clock ?? clock.current;
        const finishedGames = list.rooms.filter(
          (room): room is GameRoomSummary => 'revision' in room && room.status === 'finished',
        );
        if (finishedGames.length) {
          setFinishedRooms((current) => {
            const next = new Map(current);
            for (const room of finishedGames) rememberGameResult(next, room);
            return next;
          });
        }
        if (!reconcileTitle) return list;
        return {
          ...list,
          rooms: list.rooms.map((room) => {
            const title = reconcileTitle(room.id, room.title);
            return title === room.title ? room : { ...room, title };
          }),
        };
      } catch (error) {
        if (!signal.aborted)
          retryNotBefore.current = Math.max(retryNotBefore.current, readRetryNotBefore(error));
        throw error;
      }
    },
    [reconcileTitle],
  );
  const { data, status, error, reload: loadRooms, updateAndReload } = useResource(load, active);
  const refreshAt = data?.refreshAt;
  // Для списка оставляем три быстрых повтора. После них доступно ручное обновление.
  const { start: checkDeadline, reset: resetRetries } = useReadRetry(loadRooms, {
    error: active ? error : undefined,
    resetOnSuccessOrExit: !active || status === 'ready',
    retryNotBefore,
  });

  const reload = useCallback(() => {
    resetRetries();
    loadRooms();
  }, [loadRooms, resetRetries]);

  const revalidate = useCallback(() => setRevalidationPending(true), []);

  const rememberFinished = useCallback((id: string, finishedAt: string | null) => {
    setFinishedRooms((current) => {
      const knownDate = current.get(id)?.finishedAt;
      if (knownDate === finishedAt || (knownDate && !finishedAt)) return current;
      return new Map(current).set(id, { finishedAt });
    });
  }, []);

  const rememberFinishedGame = useCallback((room: Room) => {
    if (room.status !== 'finished') return;
    setFinishedRooms((current) => {
      if (current.get(room.id)?.snapshot === room) return current;
      const next = new Map(current);
      rememberGameResult(next, room, room);
      return next;
    });
  }, []);

  const rememberUnavailable = useCallback(
    (id: string) => {
      // Убираем недоступную комнату из кэша. При следующем успешном чтении сервер может вернуть её снова.
      updateAndReload(
        (current) =>
          current && {
            ...current,
            rooms: current.rooms.filter((room) => room.id !== id),
          },
      );
    },
    [updateAndReload],
  );

  useEffect(() => {
    if (!active || refreshAt === undefined) return;
    // Дедлайн относится к последнему принятому списку. Неудачное ручное чтение сохраняет его таймер.
    return scheduleDeadline(
      () => Math.max(refreshAt, retryNotBefore.current) - performance.now(),
      checkDeadline,
    );
  }, [active, checkDeadline, data, refreshAt]);

  useEffect(() => {
    // Переход между разделами и возврат к окну запрашивают свежий список после текущего чтения.
    if (!active || !revalidationPending || status === 'loading') return;
    return scheduleDeadline(() => retryNotBefore.current - performance.now(), checkDeadline);
  }, [active, checkDeadline, revalidationPending, status]);

  useEffect(() => {
    if (!active) return;
    let cancelCheck: (() => void) | undefined;
    function onReturn() {
      if (document.visibilityState !== 'visible' || cancelCheck) return;
      // При возврате фокус и видимость могут меняться вместе. Оба события дают одно чтение.
      const startAt = performance.now() + 50;
      cancelCheck = scheduleDeadline(
        () => Math.max(startAt, retryNotBefore.current) - performance.now(),
        () => {
          cancelCheck = undefined;
          if (document.visibilityState === 'visible') revalidate();
        },
      );
    }
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
      cancelCheck?.();
    };
  }, [active, revalidate]);

  // Подтверждённое завершение применяется и к списку, который остался в кэше после ошибки сети.
  const rooms = useMemo(
    () =>
      data?.rooms.map((room) => {
        const confirmed = finishedRooms.get(room.id);
        if (!confirmed) return room;
        const finished = {
          ...room,
          status: 'finished' as const,
          finished_at: room.finished_at ?? confirmed.finishedAt,
        };
        if (!confirmed.game) return finished;
        if (
          room.status === 'finished' &&
          'revision' in room &&
          room.revision >= confirmed.game.revision
        ) {
          return retainRoomResult(finished, confirmed.game);
        }
        return { ...finished, winner: confirmed.game.winner, reason: confirmed.game.reason };
      }),
    [data, finishedRooms],
  );
  return {
    data: rooms,
    clock: data?.clock,
    status,
    error,
    reload,
    revalidate,
    rememberFinished,
    rememberFinishedGame,
    restoreGameResult(room: Room): Room {
      const confirmed = finishedRooms.get(room.id);
      const result = confirmed?.game;
      if (!result) return room;
      // При входе из истории список или карточка комнаты могут ещё содержать состояние голосования.
      if (room.status === 'finished' && room.revision >= result.revision) {
        return retainRoomResult(room, result);
      }
      return {
        ...(confirmed.snapshot ?? room),
        title: result.title,
        status: 'finished',
        revision: result.revision,
        finished_at: result.finished_at,
        participant_count: result.participant_count,
        winner: result.winner,
        reason: result.reason,
        battle: null,
        deck: [],
      };
    },
    rememberUnavailable,
  };
}
