import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ApiError,
  currentSessionScope,
  isRoomUnavailable,
  latestServerClock,
  readRetryNotBefore,
} from './api';
import { deviceClock, estimatedTimeRemaining, scheduleDeadline, waitForDeadline } from './dates';
import { loadStandardBoard, loadStandardCards, type BoardReadOptions } from './standardRoomBoard';
import {
  createStandardRoomChanges,
  type StandardClosureState,
  type StandardRoomChanges,
} from './standardRoomChanges';
import {
  estimatedDeadlineCheckDelay,
  DEADLINE_RECHECK_MS,
  rememberStandardRoomClosed,
  standardRooms,
  type StandardRoomSnapshot,
} from './standardRooms';
import type { Card } from './types';
import { useResource } from './useResource';
import { useReadRetry } from './useReadRetry';

const CHECK_STATUS_FIRST = { checkStatusFirst: true };

export function useStandardRoomBoard(
  initial: StandardRoomSnapshot,
  rememberStandardVotes: NonNullable<BoardReadOptions['rememberVotes']>,
  sharedChanges?: StandardRoomChanges,
) {
  const roomId = initial.data.id;
  const [scope] = useState(currentSessionScope);
  const [changes] = useState(() => sharedChanges ?? createStandardRoomChanges());
  const closure = useSyncExternalStore(changes.subscribe, () => changes.closureState(roomId));
  const [fallbackClock] = useState(deviceClock);
  const [observed, setObserved] = useState(initial);
  const serverClock = useRef(initial.clock);
  const readClock = useCallback(() => serverClock.current, []);
  const [limits] = useState(() => changes.retryLimits(roomId));
  const retryNotBefore = limits.read;
  const waitForRead = useCallback(
    (signal: AbortSignal) => waitForDeadline(() => retryNotBefore.current - performance.now(), signal),
    [retryNotBefore],
  );
  const recordRetryLimit = useCallback(
    (retryAt: number, signal?: AbortSignal) => {
      if (!signal?.aborted) retryNotBefore.current = Math.max(retryNotBefore.current, retryAt);
    },
    [retryNotBefore],
  );
  const readRoomData = useCallback(
    async <T>(signal: AbortSignal, read: () => Promise<T>, previousError?: unknown) => {
      // Перечитывание после сбоя записи и обычное обновление используют общую паузу сервера.
      recordRetryLimit(readRetryNotBefore(previousError), signal);
      await waitForRead(signal);
      signal.throwIfAborted();
      try {
        return await read();
      } catch (error) {
        recordRetryLimit(readRetryNotBefore(error), signal);
        throw error;
      }
    },
    [recordRetryLimit, waitForRead],
  );
  const load = useCallback(
    (signal: AbortSignal, options?: BoardReadOptions) =>
      readRoomData(signal, () =>
        loadStandardBoard(roomId, signal, {
          ...(changes.closureState(roomId) === 'checking' ? CHECK_STATUS_FIRST : options),
          previousClock: serverClock.current,
          onRetryLimit: (retryAt) => recordRetryLimit(retryAt, signal),
          rememberVotes: rememberStandardVotes,
          reconcileRoom: changes.reconcileRoom,
          reconcileOptions: (options) => changes.reconcileOptions(roomId, options),
          onRoomRead(snapshot) {
            // Срок комнаты обновляется самостоятельно, даже когда чтение колоды заканчивается ошибкой.
            const clock = latestServerClock(serverClock.current, snapshot.clock);
            serverClock.current = clock;
            setObserved({ data: snapshot.data, clock });
          },
        }),
      ),
    [changes, readRoomData, recordRetryLimit, rememberStandardVotes, roomId],
  );
  const [historyDenied, setHistoryDenied] = useState<{ status: 'unavailable'; error: ApiError }>();
  const {
    data: loadedBoard,
    status,
    error,
    reload,
    reloadWith,
    updateAndReload,
  } = useResource(load, true, { opened: initial });
  const board = historyDenied ?? loadedBoard;
  const reloadStatus = useCallback(() => reloadWith(CHECK_STATUS_FIRST), [reloadWith]);
  // После завершения комната загружает только итог. Историю читаем по запросу
  // с той же паузой Retry-After, что и при обновлении колоды.
  const readSwipeHistory = useCallback(
    async (signal: AbortSignal) => {
      try {
        const cards = await readRoomData(signal, () =>
          loadStandardCards(roomId, signal, serverClock.current, (retryAt) =>
            recordRetryLimit(retryAt, signal),
          ),
        );
        signal.throwIfAborted();
        return { options: cards.options, votes: rememberStandardVotes(cards) };
      } catch (reason) {
        // Отзыв доступа относится ко всей комнате, включая уже загруженные итоги.
        if (!signal.aborted && isRoomUnavailable(reason)) {
          setHistoryDenied({ status: 'unavailable', error: reason });
        }
        throw reason;
      }
    },
    [readRoomData, recordRetryLimit, rememberStandardVotes, roomId],
  );
  useEffect(() => {
    if (closure === 'checking' && status === 'ready') changes.setClosureState(roomId);
  }, [changes, closure, roomId, status]);
  const { data: latestRoom, clock } = observed;
  const title = changes.displayTitle(roomId, latestRoom.title);
  const observedRoom = title === latestRoom.title ? latestRoom : { ...latestRoom, title };
  const deadline = observedRoom.deadline;
  const terminal =
    board?.status === 'finished' || board?.status === 'unavailable' || observedRoom.status === 'closed';
  const awaitingDeadline = Boolean(
    !terminal && deadline && !clock && estimatedTimeRemaining(deadline, fallbackClock) <= 0,
  );

  const { start: checkDeadline } = useReadRetry(reloadStatus, {
    error: terminal ? undefined : error,
    resetOnSuccessOrExit: terminal || status === 'ready',
    recoveryDelay: DEADLINE_RECHECK_MS,
    retryNotBefore,
  });

  useEffect(() => {
    if (terminal || !deadline) return;
    // Пока нет Date, ждём ближайшей сверки или предполагаемого дедлайна.
    const now = performance.now();
    const estimate = estimatedTimeRemaining(deadline, fallbackClock, now);
    const recheckAt = clock
      ? clock.receivedAt + Date.parse(deadline) - clock.time
      : now + estimatedDeadlineCheckDelay(estimate);
    return scheduleDeadline(
      () => Math.max(recheckAt, retryNotBefore.current) - performance.now(),
      checkDeadline,
    );
  }, [board, checkDeadline, clock, deadline, fallbackClock, retryNotBefore, terminal]);

  useLayoutEffect(
    () =>
      changes.subscribe((updatedRoomId, change) => {
        if (updatedRoomId !== roomId) return;
        // Ответ может прийти после повторного входа. Применяет его текущий экран.
        if (change.kind === 'closure-state') {
          if (change.state === 'checking') reloadStatus();
          return;
        }
        if (change.kind === 'closure') {
          updateAndReload((current) => {
            if (current?.status === 'unavailable' || current?.status === 'finished') return current;
            const title = current?.room.title ?? changes.displayTitle(roomId, change.room.title);
            return { status: 'finished', room: { ...change.room, title } };
          }, CHECK_STATUS_FIRST);
          return;
        }
        updateAndReload((current) => {
          if (!current || current.status === 'unavailable') return current;
          if (change.kind === 'title')
            return { ...current, room: { ...current.room, title: change.title } };
          if (current.status !== 'open' || current.options.some(({ id }) => id === change.option.id)) {
            return current;
          }
          const { option } = change;
          const deck = current.votes.has(option.id) ? current.deck : [...current.deck, option];
          return { ...current, options: [...current.options, option], deck };
        });
      }),
    [changes, reloadStatus, roomId, updateAndReload],
  );

  return {
    board,
    observedRoom,
    clock,
    readClock,
    awaitingDeadline,
    status,
    error,
    reload,
    reloadStatus,
    readSwipeHistory,
    updateAndReload,
    async writeRoom<T>(send: () => Promise<T>) {
      const limit = limits.write;
      if (limit && readRetryNotBefore(limit) > performance.now()) {
        // Запись ещё не отправлена. Код 429 сохраняет известный исход для логики повторного голоса.
        throw new ApiError(429, limit.message, limit.retryAt);
      }
      try {
        return await send();
      } catch (reason) {
        const retryAt = readRetryNotBefore(reason);
        if (reason instanceof ApiError && retryAt > performance.now()) {
          recordRetryLimit(retryAt);
          if (retryAt > readRetryNotBefore(limits.write)) limits.write = reason;
        }
        throw reason;
      }
    },
    readVotesForRetry(signal: AbortSignal) {
      return readRoomData(signal, () => standardRooms.votes(roomId, signal, serverClock.current));
    },
    readRoomForRetry(signal: AbortSignal, previousError: unknown) {
      return readRoomData(
        signal,
        () => standardRooms.readBoardRoom(roomId, signal, serverClock.current),
        previousError,
      );
    },
    acceptOption(option: Card) {
      changes.rememberOption(roomId, option);
    },
    beginTitleWrite: changes.beginTitleWrite,
    closure,
    readClosureState: () => changes.closureState(roomId),
    setClosureState: (state?: StandardClosureState) => changes.setClosureState(roomId, state),
    finishAndReload(room: StandardRoomSnapshot['data']) {
      if (room.status === 'closed') rememberStandardRoomClosed(room.id, scope);
      changes.rememberClosure(room);
    },
  };
}
