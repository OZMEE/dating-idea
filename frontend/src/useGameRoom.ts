import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  extendRetryLimit,
  isRoomUnavailable,
  latestServerClock,
  readRetryNotBefore,
  writeOutcomeUncertain,
} from './api';
import { battleWindow, type BattleWindow } from './battleTiming';
import { waitForDeadline } from './dates';
import { gameRoomSession, gameRooms, type GameRoomSnapshot } from './gameRooms';
import { retainRoomResult } from './roomResult';
import type { Room } from './types';
import { useBattleRecovery, type BattleRecoveryStatus } from './useBattleRecovery';
import { useGameRoomConnection } from './useGameRoomConnection';

interface ConfirmedRemoval {
  collection: 'custom_options' | 'participants';
  id: string;
  confirmedAt: number;
  revision: number;
}

export interface LiveRoomSnapshot extends GameRoomSnapshot {
  battleWindow?: BattleWindow;
}

type GameOption = Room['custom_options'][number];

interface RoomState extends LiveRoomSnapshot {
  addedOptions: GameOption[];
  removals: ConfirmedRemoval[];
  lastVerifiedRead?: VerifiedRoomRead;
}

type RoomConnection = 'connecting' | 'connected' | 'unavailable' | 'stopped';
type VerificationReason = 'access' | 'start';

const phaseOrder = { lobby: 0, voting: 1, battle: 2, finished: 3 } satisfies Record<
  Room['status'],
  number
>;

interface VerifiedRoomRead {
  sequence: number;
}

export interface RoomRefreshOptions {
  afterMutation?: boolean;
}

export type RoomRefreshResult =
  | { status: 'updated' | 'stale'; snapshot: LiveRoomSnapshot }
  | { status: 'limited'; retryAt: number; error: ApiError }
  | { status: 'unavailable' | 'cancelled' };

export type RefreshGameRoom = (options?: RoomRefreshOptions) => Promise<RoomRefreshResult>;

export interface GameRoomActionContext {
  room: Room;
  battleWindow?: BattleWindow;
  update: (snapshot: GameRoomSnapshot) => void;
  addConfirmedOption: (option: GameOption) => void;
  removeConfirmed: (collection: ConfirmedRemoval['collection'], id: string) => void;
  watchParticipantRemoval: (id: string) => { confirmed: () => boolean; stop: () => void };
  refreshRoom: RefreshGameRoom;
  resumeVoteCheckAfterPause: () => void;
  writeRoom: <T>(send: () => Promise<T>) => Promise<T>;
  currentSignal: () => AbortSignal | undefined;
  currentSnapshot: () => LiveRoomSnapshot;
  requireFreshRead: (reason: VerificationReason) => void;
  verification: Record<VerificationReason, boolean>;
  lastVerifiedRead?: VerifiedRoomRead;
}

interface GameRoomState extends GameRoomActionContext {
  clock?: GameRoomSnapshot['clock'];
  connection: RoomConnection;
  battleRecovery?: BattleRecoveryStatus;
}

function withoutRemovedEntry(room: Room, { collection, id }: ConfirmedRemoval): Room {
  if (collection === 'custom_options') {
    return { ...room, custom_options: room.custom_options.filter((option) => option.id !== id) };
  }
  const participants = room.participants.filter((participant) => participant.id !== id);
  const removed = room.participants.length - participants.length;
  return { ...room, participants, participant_count: Math.max(0, room.participant_count - removed) };
}

function roomWithConfirmedChanges({ room, addedOptions, removals }: RoomState): Room {
  const withAddedOptions = addedOptions.length
    ? { ...room, custom_options: [...room.custom_options, ...addedOptions] }
    : room;
  return removals.reduce(withoutRemovedEntry, withAddedOptions);
}

function needsRemovalOverlay(room: Room, removal: ConfirmedRemoval, readSequence: number) {
  // Запрос, начатый после DELETE, всё ещё может вернуть прежнюю ревизию комнаты.
  if (room.revision <= removal.revision) return true;
  const stillPresent = room[removal.collection].some(({ id }) => id === removal.id);
  if (removal.collection === 'custom_options') return stillPresent;
  // Полный свежий состав может показать, что участник вышел или успел вступить снова.
  const completeRoster = room.participants.length === room.participant_count;
  return !completeRoster || (stillPresent && readSequence < removal.confirmedAt);
}

function retainConfirmedVotes(room: Room, previous: Room): Room {
  const withSuperlike =
    previous.superlike_used && !room.superlike_used ? { ...room, superlike_used: true } : room;
  const choice = previous.battle?.choice;
  // Сохраняем подтверждение до рендера, даже если несколько кадров придут подряд в одном раунде.
  if (
    withSuperlike.status === 'battle' &&
    choice &&
    withSuperlike.battle.round === previous.battle?.round &&
    withSuperlike.battle.choice === null &&
    withSuperlike.battle.pair.some(({ id }) => id === choice)
  ) {
    return { ...withSuperlike, battle: { ...withSuperlike.battle, choice } };
  }
  return withSuperlike;
}

function outdatedRoom(incoming: Room, current: Room) {
  return (
    incoming.revision < current.revision ||
    phaseOrder[incoming.status] < phaseOrder[current.status] ||
    (incoming.status === 'battle' &&
      current.status === 'battle' &&
      incoming.battle.round < current.battle.round)
  );
}

function retainRoomFacts(incoming: Room, current: Room) {
  const room =
    current.status === 'finished' && incoming.status === 'finished'
      ? retainRoomResult(incoming, current)
      : incoming;
  return retainConfirmedVotes(room, current);
}

export function useGameRoom(initial: GameRoomSnapshot): GameRoomState {
  const roomId = initial.room.id;
  const [sessionRoom] = useState(() => gameRoomSession(roomId));
  const [snapshot, setSnapshot] = useState<RoomState>(() => {
    const previous = sessionRoom.snapshot;
    const clock = latestServerClock(previous?.clock, initial.clock);
    let room = initial.room;
    if (previous) {
      // Свежий вход подтверждает доступ, но ответ может содержать уже пройденный этап игры.
      const newlyFinished = room.status === 'finished' && previous.room.status !== 'finished';
      if (!newlyFinished && outdatedRoom(room, previous.room)) {
        room = previous.room;
      } else {
        room = retainRoomFacts(room, previous.room);
      }
    }
    return {
      room,
      clock,
      battleWindow: battleWindow(room.battle, clock, previous?.battleWindow),
      addedOptions: [],
      removals: [],
    };
  });
  const latestSnapshot = useRef(snapshot);
  const { clock, battleWindow: votingWindow, lastVerifiedRead } = snapshot;
  const room = useMemo(() => roomWithConfirmedChanges(snapshot), [snapshot]);
  const [unavailable, setUnavailable] = useState(false);
  const [verifyAfter, setVerifyAfter] = useState<Partial<Record<VerificationReason, number>>>({});
  const live = room.status !== 'finished';
  const lifetime = useRef<AbortController | null>(null);
  const inFlight = useRef<{ signal: AbortSignal; result: Promise<RoomRefreshResult>; sequence: number }>(
    undefined,
  );
  const delayedVerification = useRef<{ signal: AbortSignal; after: number }>(undefined);
  const participantRemovals = useRef(new Map<string, { revision: number; confirmed: boolean }>());
  const operationSequence = useRef(0);

  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const { room, clock, battleWindow } = latestSnapshot.current;
    sessionRoom.snapshot = { room, clock, battleWindow };
    return () => {
      controller.abort();
      lifetime.current = null;
    };
  }, [roomId, sessionRoom]);

  const currentSignal = useCallback(() => lifetime.current?.signal, []);
  const currentSnapshot = useCallback((): LiveRoomSnapshot => {
    const snapshot = latestSnapshot.current;
    return { ...snapshot, room: roomWithConfirmedChanges(snapshot) };
  }, []);
  const requireFreshRead = useCallback((reason: VerificationReason) => {
    // Снимок для проверки должен быть запрошен после операции с неопределённым исходом.
    const boundary = operationSequence.current;
    setVerifyAfter((previous) => ({ ...previous, [reason]: boundary }));
  }, []);

  const nextAutomaticReadAt = useCallback(() => readRetryNotBefore(sessionRoom.read), [sessionRoom]);
  const update = useCallback(
    (incoming: GameRoomSnapshot, readSequence = 0) => {
      const { room: next } = incoming;
      if (next.id !== roomId) return;
      const previous = latestSnapshot.current;
      const current = previous.room;
      // Задержанный ответ не может вернуть пройденный этап или пару финала, даже если его ревизия выше.
      const outdated = outdatedRoom(next, current);
      const clock = latestServerClock(previous.clock, incoming.clock);
      if (outdated && clock === previous.clock) return { snapshot: previous, outdated };

      const room = outdated ? current : retainRoomFacts(next, current);
      if (!outdated && room.participants.length === room.participant_count) {
        // Пока ждём DELETE, участник может исчезнуть из состава и вступить снова до прихода ответа.
        for (const [id, removal] of participantRemovals.current) {
          if (
            room.revision > removal.revision &&
            !room.participants.some((member) => member.id === id)
          ) {
            removal.confirmed = true;
          }
        }
      }
      const accepted: RoomState = {
        room,
        clock,
        battleWindow: battleWindow(room.battle, clock, previous.battleWindow),
        // Успешный POST сообщает ID. Подставляем сохранённый вариант до появления этого ID в снимке.
        addedOptions: outdated
          ? previous.addedOptions
          : previous.addedOptions.filter(
              (saved) => !room.custom_options.some(({ id }) => id === saved.id),
            ),
        removals: outdated
          ? previous.removals
          : previous.removals.filter((removal) => needsRemovalOverlay(room, removal, readSequence)),
        lastVerifiedRead:
          !outdated && readSequence ? { sequence: readSequence } : previous.lastVerifiedRead,
      };
      // Публикуем снимок синхронно: решение об отправке голоса не должно ждать перерисовки React.
      sessionRoom.snapshot = { room, clock, battleWindow: accepted.battleWindow };
      latestSnapshot.current = accepted;
      setSnapshot(accepted);
      return { snapshot: accepted, outdated };
    },
    [roomId, sessionRoom],
  );

  const markUnavailable = useCallback(() => {
    lifetime.current?.abort();
    setUnavailable(true);
  }, []);

  const refreshRoom = useCallback(
    ({ afterMutation }: RoomRefreshOptions = {}): Promise<RoomRefreshResult> => {
      const signal = currentSignal();
      if (!signal || signal.aborted) return Promise.resolve({ status: 'cancelled' });
      if (inFlight.current?.signal === signal) {
        const { result } = inFlight.current;
        // Запрос, начатый до изменения, мог получить прежнее состояние комнаты.
        return afterMutation ? result.catch(() => undefined).then(() => refreshRoom()) : result;
      }

      const limit = sessionRoom.read;
      const retryAt = readRetryNotBefore(limit);
      if (limit && performance.now() < retryAt) {
        return Promise.resolve({ status: 'limited', retryAt, error: limit });
      }

      // Ручное обновление, завершение раунда и переподключение используют один текущий запрос.
      const readSequence = ++operationSequence.current;
      function releaseRead() {
        if (inFlight.current?.result === result) inFlight.current = undefined;
      }
      const request = gameRooms.get(roomId, signal, latestSnapshot.current.clock);
      const result = request.then<RoomRefreshResult, RoomRefreshResult>(
        (snapshot) => {
          // Новый снимок может сразу запустить чтение итогов. Освобождаем запрос перед публикацией.
          releaseRead();
          if (signal.aborted) return { status: 'cancelled' };
          const reading = update(snapshot, readSequence);
          return reading
            ? { status: reading.outdated ? 'stale' : 'updated', snapshot: reading.snapshot }
            : { status: 'cancelled' };
        },
        (error: unknown) => {
          releaseRead();
          if (signal.aborted) return { status: 'cancelled' };
          if (isRoomUnavailable(error)) {
            markUnavailable();
            return { status: 'unavailable' };
          }
          sessionRoom.read = extendRetryLimit(sessionRoom.read, error);
          throw error;
        },
      );
      inFlight.current = { signal, result, sequence: readSequence };
      return result;
    },
    [currentSignal, markUnavailable, roomId, sessionRoom, update],
  );

  const verifyAfterWritePause = useCallback(
    async (signal: AbortSignal) => {
      const pending = delayedVerification.current;
      if (pending?.signal === signal) {
        pending.after = operationSequence.current;
        return;
      }
      const verification = { signal, after: operationSequence.current };
      delayedVerification.current = verification;
      try {
        await waitForDeadline(() => nextAutomaticReadAt() - performance.now(), signal);
      } finally {
        if (delayedVerification.current === verification) delayedVerification.current = undefined;
      }
      const { room, lastVerifiedRead } = latestSnapshot.current;
      if (room.status === 'finished' || (lastVerifiedRead?.sequence ?? 0) > verification.after) return;
      // Запрос, начатый до сбоя записи, не подходит для сверки. С более новым чтением делим один запрос.
      const reading = inFlight.current;
      await refreshRoom({
        afterMutation: reading !== undefined && reading.sequence <= verification.after,
      });
    },
    [nextAutomaticReadAt, refreshRoom],
  );

  const resumeVoteCheckAfterPause = useCallback(() => {
    const signal = currentSignal();
    if (!signal || nextAutomaticReadAt() <= performance.now()) return;
    // При повторном входе голос всё ещё ждёт проверки, а таймер прежнего экрана уже отменён.
    void verifyAfterWritePause(signal).catch(() => undefined);
  }, [currentSignal, nextAutomaticReadAt, verifyAfterWritePause]);

  async function writeRoom<T>(send: () => Promise<T>) {
    const signal = currentSignal();
    signal?.throwIfAborted();
    const limit = sessionRoom.write;
    if (limit && readRetryNotBefore(limit) > performance.now()) {
      // Запрос ещё не отправлен. Этот отказ не делает исход новой записи неопределённым.
      throw new ApiError(429, limit.message, limit.retryAt);
    }
    try {
      return await send();
    } catch (error) {
      if (error instanceof ApiError && readRetryNotBefore(error) > performance.now()) {
        sessionRoom.read = extendRetryLimit(sessionRoom.read, error);
        sessionRoom.write = extendRetryLimit(sessionRoom.write, error);
        if (signal && !signal.aborted && writeOutcomeUncertain(error)) {
          void verifyAfterWritePause(signal).catch(() => undefined);
        }
      }
      throw error;
    }
  }

  function addConfirmedOption(option: GameOption) {
    const previous = latestSnapshot.current;
    if (roomWithConfirmedChanges(previous).custom_options.some(({ id }) => id === option.id)) return;
    const accepted = { ...previous, addedOptions: [...previous.addedOptions, option] };
    latestSnapshot.current = accepted;
    setSnapshot(accepted);
  }

  function removeConfirmed(collection: ConfirmedRemoval['collection'], id: string) {
    const previous = latestSnapshot.current;
    if (!roomWithConfirmedChanges(previous)[collection].some((entry) => entry.id === id)) return;
    const confirmedAt = ++operationSequence.current;
    const accepted = {
      ...previous,
      addedOptions:
        collection === 'custom_options'
          ? previous.addedOptions.filter((option) => option.id !== id)
          : previous.addedOptions,
      removals: [
        ...previous.removals,
        { collection, id, confirmedAt, revision: previous.room.revision },
      ],
    };
    latestSnapshot.current = accepted;
    setSnapshot(accepted);
  }

  function watchParticipantRemoval(id: string) {
    const pending = participantRemovals.current;
    const removal = { revision: latestSnapshot.current.room.revision, confirmed: false };
    pending.set(id, removal);
    return {
      confirmed: () => removal.confirmed,
      stop() {
        if (pending.get(id) === removal) pending.delete(id);
      },
    };
  }

  const battleRecovery = useBattleRecovery(unavailable ? undefined : votingWindow, refreshRoom);
  const acceptSocketSnapshot = useCallback(
    (incoming: GameRoomSnapshot) => update(incoming)?.outdated === false,
    [update],
  );
  const transport = useGameRoomConnection({
    roomId,
    live,
    currentSignal,
    nextAutomaticReadAt,
    refreshRoom,
    onSnapshot: acceptSocketSnapshot,
    onUnavailable: markUnavailable,
    battleRecovery,
  });

  // Принимаем в расчёт только те чтения, снимок которых оказался актуальным.
  const verifiedThrough = lastVerifiedRead?.sequence ?? 0;
  const verification = {
    access: (verifyAfter.access ?? -1) >= verifiedThrough,
    start: (verifyAfter.start ?? -1) >= verifiedThrough,
  };
  return {
    room,
    clock,
    battleWindow: votingWindow,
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
    battleRecovery,
    connection: unavailable ? 'unavailable' : live ? transport : 'stopped',
  };
}
