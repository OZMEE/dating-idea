import { useCallback, useEffect, useRef } from 'react';
import { isRoomUnavailable, writeOutcomeUncertain } from './api';
import { battleTimeRemaining } from './battleTiming';
import { gameRooms, gameOptionSaver } from './gameRooms';
import type { CustomOption } from './roomPaths';
import type { Filters, Room, Vote } from './types';
import type {
  GameRoomActionContext,
  LiveRoomSnapshot,
  RoomRefreshOptions,
  RoomRefreshResult,
} from './useGameRoom';
import { usePendingVote, type VoteSelection } from './usePendingVote';
import { useRoomAction, type RoomActionResult } from './useRoomAction';
import { coordinates } from './vk';

type GameAction =
  'ready' | 'start' | 'vote' | 'battle' | 'member' | 'settings' | 'option' | 'remove-option';

function actionScope(room: Room) {
  return room.status === 'battle' ? `battle:${room.battle.round}` : room.status;
}

function canStartGame(room: Room, userId: string) {
  if (room.status !== 'lobby' || room.owner_id !== userId) return false;
  const { participants, participant_count: participantCount } = room;
  // Готовность можно оценить, только если в снимке есть полный состав и сам организатор.
  return (
    participants.length === participantCount &&
    participants.some(({ id }) => id === userId) &&
    participants.every((member) => member.status === 'ready')
  );
}

function memberMissingFromRoster(room: Room, memberId: string) {
  return (
    room.participants.length === room.participant_count &&
    !room.participants.some(({ id }) => id === memberId)
  );
}

function settingsMatch(room: Room, title: string, filters: Filters) {
  return (
    room.title === title &&
    room.filters.genre === filters.genre &&
    room.filters.year_from === filters.year_from &&
    room.filters.year_to === filters.year_to &&
    room.filters.radius === filters.radius &&
    room.filters.cuisine === filters.cuisine
  );
}

function selectionIsUnresolved(room: Room, selection: VoteSelection) {
  if (selection.kind === 'swipe') {
    return (
      room.status === 'voting' &&
      (selection.value !== 'superlike' || !room.superlike_used) &&
      room.deck.some(({ id }) => id === selection.cardId)
    );
  }
  if (room.status !== 'battle') return false;
  const { battle } = room;
  return (
    battle.round === selection.round &&
    battle.choice === null &&
    battle.pair.some(({ id }) => id === selection.cardId)
  );
}

function canSelect({ room, battleWindow }: LiveRoomSnapshot, selection: VoteSelection) {
  return (
    selectionIsUnresolved(room, selection) &&
    (selection.kind === 'swipe' || (battleWindow !== undefined && battleTimeRemaining(battleWindow) > 0))
  );
}

function verifiedSnapshot(result: RoomRefreshResult, message: string): LiveRoomSnapshot {
  if (result.status === 'updated') return result.snapshot;
  if (result.status === 'limited') throw result.error;
  throw new Error(message);
}

export function useGameRoomActions(
  {
    room,
    battleWindow,
    update,
    addConfirmedOption,
    removeConfirmed,
    watchParticipantRemoval,
    refreshRoom,
    resumeVoteCheckAfterPause,
    writeRoom,
    currentSignal,
    currentSnapshot,
    requireFreshRead,
    verification,
    lastVerifiedRead,
  }: GameRoomActionContext,
  userId: string,
  onLeave: () => void,
) {
  const scope = actionScope(room);
  const actionState = useRoomAction<GameAction>(scope);
  const refresh = useRoomAction<'refresh'>(scope);
  const { run: refreshAction, clearError: clearRefreshError } = refresh;
  const { clearError, error } = actionState;
  const readyToVerify = useRef<'ready' | 'waiting'>(undefined);
  const removedOptionToVerify = useRef<string>(undefined);
  const removedMemberToVerify = useRef<string>(undefined);
  const ownStatus = room.participants.find(({ id }) => id === userId)?.status;
  const { access: accessNeedsCheck, start: startNeedsCheck } = verification;
  const { id: roomId, mode } = room;
  const {
    pendingVote,
    confirmedSwipes,
    getBattleChoice,
    rememberBattleChoice,
    rememberUsedSuperlike,
    acknowledge,
    submit,
  } = usePendingVote('game', roomId, scope);
  const serverBattle = room.battle;
  const previousChoice = serverBattle && getBattleChoice(serverBattle.round);
  const battle =
    serverBattle &&
    !serverBattle.choice &&
    previousChoice &&
    serverBattle.pair.some(({ id }) => id === previousChoice)
      ? { ...serverBattle, choice: previousChoice }
      : serverBattle;
  const deck = confirmedSwipes
    ? room.deck.filter(({ id }) => !confirmedSwipes.cards.has(id))
    : room.deck;
  const voted = Math.min(room.total, room.done + room.deck.length - deck.length);
  const selectionUnresolved = Boolean(pendingVote && selectionIsUnresolved(room, pendingVote.selection));
  const selectionAvailable = Boolean(
    pendingVote && canSelect({ room, battleWindow }, pendingVote.selection),
  );

  const reloadRoom = useCallback(
    (options?: RoomRefreshOptions) => {
      return refreshAction('refresh', async () => {
        const result = await refreshRoom(options);
        if (result.status === 'limited') throw result.error;
      });
    },
    [refreshAction, refreshRoom],
  );

  useEffect(() => {
    if (lastVerifiedRead) clearRefreshError();
  }, [clearRefreshError, lastVerifiedRead]);

  useEffect(() => {
    if (error && readyToVerify.current && ownStatus === readyToVerify.current) {
      readyToVerify.current = undefined;
      clearError('ready');
    }
  }, [clearError, error, ownStatus]);

  useEffect(() => {
    const id = removedOptionToVerify.current;
    if (error && id !== undefined && !room.custom_options.some((option) => option.id === id)) {
      removedOptionToVerify.current = undefined;
      clearError('remove-option');
    }
  }, [clearError, error, room.custom_options]);

  useEffect(() => {
    const id = removedMemberToVerify.current;
    if (error && id !== undefined && memberMissingFromRoster(room, id)) {
      removedMemberToVerify.current = undefined;
      clearError('member');
    }
  }, [clearError, error, room]);

  useEffect(() => {
    if (serverBattle?.choice) rememberBattleChoice(serverBattle.round, serverBattle.choice);
  }, [rememberBattleChoice, serverBattle]);

  useEffect(() => {
    // Снимок подтверждает расход суперлайка и при голосовании из другой вкладки.
    if (room.superlike_used) rememberUsedSuperlike();
  }, [rememberUsedSuperlike, room.superlike_used]);

  useEffect(() => {
    if (!pendingVote || pendingVote.status === 'sending' || pendingVote.status === 'retrying') return;
    if (pendingVote.status === 'confirmed') {
      // Принятый голос уже исключён из колоды. Сверяем устаревший снимок в фоне, чтобы не задерживать следующий свайп.
      acknowledge(pendingVote);
      if (selectionAvailable) void refreshRoom({ afterMutation: true }).catch(() => undefined);
      return;
    }
    if (!selectionUnresolved) {
      // Подтверждение приходит со снимком комнаты. Локальный таймер может быть уточнён поздним Date.
      acknowledge(pendingVote);
      clearError(pendingVote.selection.kind === 'swipe' ? 'vote' : 'battle');
    } else if (selectionAvailable) {
      resumeVoteCheckAfterPause();
      void reloadRoom({ afterMutation: true });
    }
  }, [
    acknowledge,
    clearError,
    pendingVote,
    refreshRoom,
    reloadRoom,
    resumeVoteCheckAfterPause,
    selectionAvailable,
    selectionUnresolved,
  ]);

  async function run(
    action: GameAction,
    operation: (signal: AbortSignal) => Promise<void>,
  ): Promise<RoomActionResult> {
    const signal = currentSignal();
    if (!signal || signal.aborted || accessNeedsCheck || actionScope(currentSnapshot().room) !== scope) {
      return { status: 'skipped' };
    }
    const result = await actionState.run(action, async () => {
      try {
        await operation(signal);
      } catch (reason) {
        if (
          !signal.aborted &&
          actionScope(currentSnapshot().room) === scope &&
          isRoomUnavailable(reason)
        ) {
          // Отказ может относиться к комнате или конкретной записи. Уточняем доступ отдельным чтением.
          requireFreshRead('access');
          await reloadRoom({ afterMutation: true });
        }
        if (!signal.aborted) throw reason;
      }
    });
    return signal.aborted ? { status: 'skipped' } : result;
  }

  async function verifyRoomChange(confirmed: () => boolean) {
    if (confirmed()) return true;
    await refreshRoom({ afterMutation: true }).catch(() => undefined);
    return confirmed();
  }

  function changeSettings(title: string, filters: Filters, onSaved: () => void) {
    return run('settings', async (signal) => {
      const before = currentSnapshot().room;
      if (before.owner_id !== userId) return;
      // Обновление из WebSocket могло подтвердить предыдущую запись, пока форма оставалась открытой.
      if (settingsMatch(before, title, filters)) {
        onSaved();
        return;
      }
      const previousRevision = before.revision;
      try {
        const snapshot = await writeRoom(() => gameRooms.update(roomId, title, filters));
        signal.throwIfAborted();
        update(snapshot);
      } catch (reason) {
        if (signal.aborted || !writeOutcomeUncertain(reason)) throw reason;
        const observed = currentSnapshot().room;
        // Потерянный PATCH сверяем по названию и всем отправленным фильтрам.
        if (!(observed.revision > previousRevision && settingsMatch(observed, title, filters))) {
          const result = await refreshRoom({ afterMutation: true }).catch(() => undefined);
          signal.throwIfAborted();
          const latest = currentSnapshot().room;
          const verified = result?.status === 'updated' || latest.revision > previousRevision;
          if (!verified || !settingsMatch(latest, title, filters)) throw reason;
        }
      }
      onSaved();
    });
  }

  function readyUp(ready: boolean) {
    return run('ready', async (signal) => {
      const participant = currentSnapshot().room.participants.find(({ id }) => id === userId);
      if (participant?.status !== (ready ? 'waiting' : 'ready')) return;
      const expected = ready ? 'ready' : 'waiting';
      function statusConfirmed() {
        return currentSnapshot().room.participants.some(
          ({ id, status }) => id === userId && status === expected,
        );
      }

      try {
        const snapshot = await writeRoom(() => {
          readyToVerify.current = undefined;
          return gameRooms.ready(roomId, ready);
        });
        if (!signal.aborted) update(snapshot);
      } catch (reason) {
        if (signal.aborted || !writeOutcomeUncertain(reason)) throw reason;
        // Потерянный ответ мог прийти после события сокета. Сверяем статус без повторного POST.
        if ((await verifyRoomChange(statusConfirmed)) || signal.aborted) return;
        readyToVerify.current = expected;
        throw reason;
      }
    });
  }

  function submitSelection(selection: VoteSelection, retry = false) {
    const action = selection.kind === 'swipe' ? 'vote' : 'battle';
    return submit<AbortSignal>({
      selection,
      retry,
      run: (write) => run(action, write),
      async write(signal) {
        const verification = retry ? await refreshRoom({ afterMutation: true }) : undefined;
        signal.throwIfAborted();
        const current = currentSnapshot();
        if (!canSelect(current, selection)) {
          const battle = current.room.battle;
          return selection.kind === 'battle' &&
            battle?.round === selection.round &&
            battle.choice === selection.cardId
            ? 'verified'
            : 'skipped';
        }
        // Если свежий WebSocket уже подтвердил выбор, запись завершилась выше. Повторный запрос требует принятой HTTP-сверки.
        if (verification) {
          verifiedSnapshot(
            verification,
            'Состояние комнаты ещё не обновилось. Повторите проверку голоса.',
          );
        }
        const snapshot = await writeRoom(() =>
          selection.kind === 'swipe'
            ? gameRooms.vote(roomId, selection.cardId, selection.value)
            : gameRooms.choose(roomId, selection.round, selection.cardId),
        );
        // Результат отправки остаётся известным и после выхода. Новый экран при необходимости обновит колоду.
        if (!signal.aborted) update(snapshot);
        return 'written';
      },
    });
  }

  function removeParticipant(id: string) {
    return run('member', async (signal) => {
      const leaving = id === userId;
      if (!leaving && currentSnapshot().room.owner_id !== userId) return;
      const removal = watchParticipantRemoval(id);
      function leaveCurrentRoom() {
        // Сокет может потерять доступ раньше ответа DELETE. Для перехода важен экран, который ещё открыт.
        if (currentSignal() === signal) onLeave();
      }

      try {
        await writeRoom(() => {
          removedMemberToVerify.current = undefined;
          return gameRooms.removeParticipant(roomId, id);
        });
        if (leaving) {
          leaveCurrentRoom();
          return;
        }
        signal.throwIfAborted();
        if (!removal.confirmed()) removeConfirmed('participants', id);
        await reloadRoom({ afterMutation: true });
      } catch (reason) {
        if (!writeOutcomeUncertain(reason)) throw reason;
        // Отсутствие участника подтверждает полный состав. Для собственного выхода также проверяем потерю доступа.
        const checked = await verifyRoomChange(
          () =>
            signal.aborted || removal.confirmed() || memberMissingFromRoster(currentSnapshot().room, id),
        );
        if (checked) {
          if (leaving) leaveCurrentRoom();
          return;
        }
        removedMemberToVerify.current = id;
        throw reason;
      } finally {
        removal.stop();
      }
    });
  }

  function start(demo = false) {
    if (startNeedsCheck || !canStartGame(currentSnapshot().room, userId)) return;
    return run('start', async (signal) => {
      const location = mode === 'places' && !demo ? await coordinates(signal) : {};
      // VK может ответить после выхода из комнаты. Проверяем состояние перед отправкой POST.
      signal.throwIfAborted();
      if (!canStartGame(currentSnapshot().room, userId)) return;
      try {
        const snapshot = await writeRoom(() => gameRooms.start(roomId, location));
        signal.throwIfAborted();
        update(snapshot);
      } catch (reason) {
        if (!signal.aborted && writeOutcomeUncertain(reason)) {
          if (currentSnapshot().room.status !== 'lobby') return;
          // Запуск мог сохраниться. До свежего снимка следующий POST недоступен.
          requireFreshRead('start');
          await reloadRoom({ afterMutation: true });
          if (currentSnapshot().room.status !== 'lobby') return;
        }
        throw reason;
      }
    });
  }

  function addOption(option: CustomOption, onSaved: () => void, startNew?: boolean) {
    return run('option', async (signal) => {
      const saved = await gameOptionSaver.save(roomId, option, {
        signal,
        startNew,
        addOption: (id, draft) => writeRoom(() => gameRooms.addOption(id, draft)),
        async readOptions() {
          // Проверка после потери ответа использует общий лимит и принимает только свежий снимок.
          const result = await refreshRoom({ afterMutation: true });
          signal.throwIfAborted();
          return verifiedSnapshot(result, 'Варианты комнаты ещё не обновились.').room.custom_options;
        },
      });
      signal.throwIfAborted();
      addConfirmedOption({
        ...option,
        id: saved.id,
        kind: mode,
        image: null,
        tags: [],
        meta: 'Свой вариант',
        participant_owner_id: userId,
      });
      onSaved();
      await reloadRoom({ afterMutation: true });
    });
  }

  function removeOption(id: string) {
    return run('remove-option', async (signal) => {
      function optionMissing() {
        return !currentSnapshot().room.custom_options.some((option) => option.id === id);
      }

      if (optionMissing()) return;
      try {
        await writeRoom(() => {
          removedOptionToVerify.current = undefined;
          return gameRooms.removeOption(roomId, id);
        });
      } catch (reason) {
        if (signal.aborted || !writeOutcomeUncertain(reason)) throw reason;
        // Если ответ потерялся, сверяем список через GET. Повторный DELETE здесь не нужен.
        if ((await verifyRoomChange(optionMissing)) || signal.aborted) return;
        removedOptionToVerify.current = id;
        throw reason;
      }
      signal.throwIfAborted();
      removeConfirmed('custom_options', id);
      await reloadRoom({ afterMutation: true });
    });
  }

  return {
    pending: actionState.pending,
    error: actionState.error,
    clearError: actionState.clearError,
    refreshing: Boolean(refresh.pending),
    accessNeedsCheck,
    startNeedsCheck,
    canStart: canStartGame(room, userId),
    refreshError: refresh.error,
    reloadRoom,
    start,
    removeParticipant,
    addOption,
    optionNeedsVerification: (option: CustomOption) => gameOptionSaver.needsVerification(roomId, option),
    removeOption,
    readyUp,
    deck,
    voted,
    battle,
    superlikeUsed: room.superlike_used || Boolean(confirmedSwipes?.superlikeUsed),
    vote: (cardId: string, value: Vote) => submitSelection({ kind: 'swipe', cardId, value }),
    pendingVote:
      pendingVote?.status !== 'confirmed' && (selectionAvailable || pendingVote?.status === 'retrying')
        ? pendingVote
        : undefined,
    retryVote: (selection: VoteSelection) => submitSelection(selection, true),
    choose: (round: number, optionId: string) =>
      submitSelection({ kind: 'battle', round, cardId: optionId }),
    changeSettings,
  };
}
