import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, currentSessionScope, isRoomUnavailable, writeOutcomeUncertain } from './api';
import type { CustomOption } from './roomPaths';
import { createStandardResultsReader, type StandardResultsReader } from './standardResultsReader';
import type { StandardRoomChanges } from './standardRoomChanges';
import {
  confirmStandardRoomClosed,
  DEADLINE_RECHECK_MS,
  standardFinishedAt,
  standardOptionCard,
  standardOptionSaver,
  standardRoomFinished,
  standardRooms,
  type StandardRoom,
  type StandardRoomSnapshot,
} from './standardRooms';
import type { Card, Vote } from './types';
import { usePendingVote } from './usePendingVote';
import { useReadRetry } from './useReadRetry';
import { useResource } from './useResource';
import { useRoomAction } from './useRoomAction';
import { useStandardRoomBoard } from './useStandardRoomBoard';
import { UnconfirmedWriteError } from './verifyWrite';

type StandardAction = 'settings' | 'option' | 'vote' | 'close';

export function useStandardRoom({
  initial,
  changes,
  resultsReader,
  dismissDialog,
  onFinished,
  onWinner,
  onUnavailable,
}: {
  initial: StandardRoomSnapshot;
  changes?: StandardRoomChanges;
  resultsReader?: StandardResultsReader;
  dismissDialog: () => void;
  onFinished?: (id: string, finishedAt: string | null) => void;
  onWinner?: (id: string, winner: Card | null) => void;
  onUnavailable?: (id: string) => void;
}) {
  const roomId = initial.data.id;
  const [reader] = useState(() => resultsReader ?? createStandardResultsReader());
  const { pendingVote, acknowledge, rememberStandardVotes, forgetStandardVotes, submit } =
    usePendingVote('standard', roomId);
  const {
    board,
    observedRoom,
    clock,
    readClock,
    readVotesForRetry,
    readSwipeHistory,
    readRoomForRetry,
    awaitingDeadline,
    status,
    updateAndReload,
    error: loadingError,
    reload,
    reloadStatus,
    writeRoom,
    finishAndReload,
    acceptOption,
    beginTitleWrite,
    closure,
    readClosureState,
    setClosureState,
  } = useStandardRoomBoard(initial, rememberStandardVotes, changes);
  const { pending, error, run, clearError } = useRoomAction<StandardAction>();
  const unconfirmedVote = pendingVote?.status === 'unconfirmed' ? pendingVote : undefined;
  const confirmedVote = pendingVote?.status === 'confirmed' ? pendingVote : undefined;
  const retrying = pendingVote?.status === 'retrying';
  const recoveryVote = retrying || unconfirmedVote ? pendingVote?.selection : undefined;
  const savedChoice =
    recoveryVote?.kind === 'swipe' && board?.status === 'open'
      ? board.serverVotes.get(recoveryVote.cardId)
      : undefined;
  const voteConflict =
    recoveryVote?.kind === 'swipe' && savedChoice !== undefined && savedChoice !== recoveryVote.value;
  const [checkingAccess, setCheckingAccess] = useState(false);
  const finished = board?.status === 'finished';
  // Метаданные обновляются отдельным чтением, даже если на экране осталась предыдущая колода.
  const room = finished ? board.room : observedRoom;
  // Уточнение часов используется при следующем запросе и не перезапускает загрузку с Retry-After.
  const loadWinner = useCallback(
    (signal: AbortSignal) => reader.read(roomId, signal, readClock),
    [readClock, reader, roomId],
  );
  // Статус комнаты уже подтверждён. Итоги могут загружаться и повторяться независимо от него.
  const results = useResource(loadWinner, finished);
  const { start: reloadResults } = useReadRetry(results.reload, {
    error: finished ? results.error : undefined,
    resetOnSuccessOrExit: !finished || results.status === 'ready',
    retryInitialRead: true,
    recoveryDelay: DEADLINE_RECHECK_MS,
  });
  const open = !finished && !standardRoomFinished(observedRoom, clock);
  const reportedFinished = useRef<{ id: string; finishedAt: string | null }>(undefined);
  const reportFinished = useCallback(
    (room: StandardRoom) => {
      if (!onFinished) return;
      const { id } = room;
      const finishedAt = standardFinishedAt(room);
      const previous = reportedFinished.current;
      // Дополняем запись, если после сообщения о закрытии удалось подтвердить точный дедлайн.
      if (previous?.id === id && (previous.finishedAt || !finishedAt)) return;
      reportedFinished.current = { id, finishedAt };
      onFinished(id, finishedAt);
    },
    [onFinished],
  );
  const closing = closure === 'sending';
  const busy = Boolean(pending) || closing;
  const checkingRoom = closure === 'checking' || (checkingAccess && status !== 'ready');
  const actionsBusy = busy || checkingRoom;
  const refreshing = (finished ? results.status : status) === 'loading';
  const readError = finished ? results.error : loadingError;
  const unavailable =
    board?.status === 'unavailable'
      ? board.error
      : isRoomUnavailable(results.error)
        ? results.error
        : undefined;
  const unavailableConfirmed = Boolean(unavailable);
  const screen = useRef<AbortController>(undefined);
  const votingWindow = useRef({ room: observedRoom, clock, finished, unavailableConfirmed });
  useLayoutEffect(() => {
    const controller = new AbortController();
    screen.current = controller;
    return () => controller.abort();
  }, [roomId]);
  useLayoutEffect(() => {
    votingWindow.current = { room: observedRoom, clock, finished, unavailableConfirmed };
  }, [observedRoom, clock, finished, unavailableConfirmed]);

  useEffect(() => {
    if (finished) reportFinished(room);
  }, [finished, reportFinished, room]);

  useEffect(() => {
    if (finished && results.status === 'ready') onWinner?.(roomId, results.data);
  }, [finished, onWinner, results.data, results.status, roomId]);

  useEffect(() => {
    if (!unavailableConfirmed) return;
    forgetStandardVotes();
    onUnavailable?.(roomId);
  }, [forgetStandardVotes, onUnavailable, roomId, unavailableConfirmed]);

  useEffect(() => {
    if (status === 'ready') setCheckingAccess(false);
  }, [status]);

  useEffect(() => {
    // У истёкшей комнаты состояние сверяет таймер дедлайна. Голос не должен прерывать эту сверку.
    if (unconfirmedVote && open) reload();
  }, [open, reload, unconfirmedVote]);

  useEffect(() => {
    if (!confirmedVote) return;
    // Сразу скрываем карточку. Хранилище сохранит это подтверждение при последующих чтениях.
    updateAndReload((current) =>
      current?.status === 'open'
        ? { ...current, deck: current.deck.filter(({ id }) => id !== confirmedVote.selection.cardId) }
        : current,
    );
    acknowledge(confirmedVote);
  }, [acknowledge, confirmedVote, updateAndReload]);

  useEffect(() => {
    if (status !== 'ready' || !unconfirmedVote) return;
    const { selection } = unconfirmedVote;
    if (
      board?.status !== 'open' ||
      !board.options.some(({ id }) => id === selection.cardId) ||
      (selection.kind === 'swipe' && board.serverVotes.get(selection.cardId) === selection.value)
    ) {
      acknowledge(unconfirmedVote);
      clearError('vote');
    }
  }, [acknowledge, board, clearError, status, unconfirmedVote]);

  function runStandardAction(action: StandardAction, operation: () => Promise<void>) {
    if (readClosureState()) return Promise.resolve({ status: 'skipped' } as const);
    return run(action, async () => {
      const scope = currentSessionScope();
      try {
        await operation();
      } catch (reason) {
        if (!confirmStandardRoomClosed(room.id, reason, scope)) {
          if (action === 'close')
            setClosureState(writeOutcomeUncertain(reason) ? 'checking' : undefined);
          if (isRoomUnavailable(reason)) {
            // 404 может относиться к карточке или комнате. Блокируем действия до свежего снимка.
            setCheckingAccess(true);
            dismissDialog();
            reload();
          } else if (reason instanceof ApiError && reason.status === 400) {
            reloadStatus();
          }
          throw reason;
        }
        // Ответ на действие подтверждает закрытие. Загрузка итогов уже может начаться.
        dismissDialog();
        finishAndReload(room);
        reportFinished(room);
      }
    });
  }

  function addOption(option: CustomOption, startNew?: boolean) {
    return runStandardAction('option', async () => {
      try {
        const saved = await standardOptionSaver.save(room.id, option, {
          startNew,
          addOption: (id, draft) => writeRoom(() => standardRooms.addOption(id, draft)),
        });
        acceptOption(standardOptionCard(saved));
      } catch (reason) {
        if (reason instanceof UnconfirmedWriteError && reason.observation === 'found') reload();
        throw reason;
      }
      dismissDialog();
    });
  }

  function updateTitle(title: string) {
    const signal = screen.current?.signal;
    return runStandardAction('settings', async () => {
      const acceptTitle = beginTitleWrite(room);
      let updated: typeof room;
      try {
        updated = await writeRoom(() => standardRooms.update(room.id, title));
      } catch (error) {
        if (!signal || signal.aborted || !writeOutcomeUncertain(error)) throw error;
        // Запись могла сохраниться. Подтверждаем её точным заголовком из свежего ответа комнаты.
        const snapshot = await readRoomForRetry(signal, error).catch((reason: unknown) => {
          throw isRoomUnavailable(reason) ? reason : error;
        });
        if (signal.aborted || snapshot.data.title !== title) throw error;
        updated = snapshot.data;
      }
      acceptTitle(updated);
      if (updated.status === 'closed') finishAndReload(updated);
      dismissDialog();
    });
  }

  function closeRoom() {
    return runStandardAction('close', async () => {
      setClosureState('sending');
      const closed = await writeRoom(() => standardRooms.close(room.id));
      finishAndReload(closed);
      reportFinished(closed);
    });
  }

  function submitVote(cardId: string, value: Vote, { retry = false } = {}) {
    const signal = screen.current?.signal;
    function votingIsOpen() {
      const current = votingWindow.current;
      return (
        !signal?.aborted &&
        !readClosureState() &&
        !current.finished &&
        !current.unavailableConfirmed &&
        !standardRoomFinished(current.room, current.clock)
      );
    }

    if (!signal || (value !== 'like' && value !== 'pass') || !votingIsOpen()) {
      return Promise.resolve({ status: 'skipped' } as const);
    }
    return submit<void>({
      selection: { kind: 'swipe', cardId, value },
      retry,
      run: (write) => runStandardAction('vote', write),
      async write() {
        if (retry) {
          try {
            const votes = await readVotesForRetry(signal);
            if (!signal.aborted && votes.get(cardId) === value) return 'verified';
          } catch (error) {
            if (!signal.aborted) throw error;
          }
        }
        // Пока шла сверка, пользователь мог уйти или мог закончиться раунд. Уже отправленный PATCH не отменяем.
        if (!votingIsOpen()) return 'skipped';
        // Запоминаем паузу до уведомления экрана о потерянном голосе и запуска сверки.
        await writeRoom(() => standardRooms.vote(roomId, cardId, value));
        return 'written';
      },
    });
  }

  function vote(card: Card, value: Vote) {
    return submitVote(card.id, value);
  }

  return {
    room,
    board,
    finished,
    open,
    unavailable,
    awaitingDeadline,
    refreshing,
    checkingRoom,
    actionsBusy,
    busy,
    closing,
    checkingClosure: closure === 'checking',
    error,
    readError,
    winner: results.data,
    pendingVote,
    recoveryVote,
    voteConflict,
    retrying,
    clearError,
    // При ручном обновлении проверяем закрытие до загрузки колоды и сразу показываем итоги.
    refresh: finished ? reloadResults : reloadStatus,
    readSwipeHistory,
    addOption,
    optionNeedsVerification: (option: CustomOption) =>
      standardOptionSaver.needsVerification(room.id, option),
    updateTitle,
    closeRoom,
    submitVote,
    vote,
  };
}
