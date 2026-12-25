import {
  currentSessionScope,
  isRoomUnavailable,
  latestServerClock,
  readRetryNotBefore,
  type ApiError,
  type ServerClock,
} from './api';
import {
  observeStandardRoom,
  standardRooms,
  type StandardRoom,
  type StandardRoomSnapshot,
  type StandardVote,
} from './standardRooms';
import type { Card } from './types';

type Board =
  | {
      status: 'open';
      room: StandardRoom;
      clock?: ServerClock;
      options: Card[];
      deck: Card[];
      votes: ReadonlyMap<string, StandardVote>;
      serverVotes: ReadonlyMap<string, StandardVote>;
    }
  | { status: 'finished'; room: StandardRoom }
  | { status: 'unavailable'; error: ApiError };

export interface BoardReadOptions {
  opened?: StandardRoomSnapshot;
  checkStatusFirst?: boolean;
  previousClock?: ServerClock;
  onRoomRead?: (snapshot: StandardRoomSnapshot) => void;
  onRetryLimit?: (retryAt: number) => void;
  rememberVotes?: (cards: StandardCards) => ReadonlyMap<string, StandardVote>;
  reconcileRoom?: (room: StandardRoom) => StandardRoom;
  reconcileOptions?: (options: Card[]) => Card[];
}

function preferredReadError(preferred: unknown, other: unknown) {
  if (isRoomUnavailable(preferred)) return preferred;
  if (isRoomUnavailable(other)) return other;
  return readRetryNotBefore(other) > readRetryNotBefore(preferred) ? other : preferred;
}

function readCardData<T>(request: Promise<T>, onRetryLimit?: BoardReadOptions['onRetryLimit']) {
  return request.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => {
      // Сообщаем о паузе сразу, пока второй запрос колоды ещё выполняется.
      const retryAt = readRetryNotBefore(error);
      if (retryAt) onRetryLimit?.(retryAt);
      // Отказ в доступе закрывает экран сразу. Сетевые ошибки собираем с обоих запросов для Retry-After.
      if (isRoomUnavailable(error)) throw error;
      return { ok: false as const, error };
    },
  );
}

export type StandardCards = Awaited<ReturnType<typeof loadStandardCards>>;

export async function loadStandardCards(
  id: string,
  signal: AbortSignal,
  clock?: ServerClock,
  onRetryLimit?: BoardReadOptions['onRetryLimit'],
) {
  const [options, voted] = await Promise.all([
    readCardData(standardRooms.options(id, signal, clock), onRetryLimit),
    readCardData(standardRooms.votes(id, signal, clock), onRetryLimit),
  ]);
  if (!options.ok) {
    throw voted.ok ? options.error : preferredReadError(options.error, voted.error);
  }
  if (!voted.ok) throw voted.error;
  return { options: options.value, votes: voted.value };
}

export async function loadStandardBoard(
  id: string,
  signal: AbortSignal,
  {
    opened,
    checkStatusFirst,
    previousClock,
    onRoomRead,
    onRetryLimit,
    rememberVotes,
    reconcileRoom,
    reconcileOptions,
  }: BoardReadOptions = {},
): Promise<Board> {
  const scope = currentSessionScope();
  try {
    // У дедлайна сначала проверяем статус, чтобы загрузка колоды не задерживала показ итогов.
    const initial =
      opened ??
      (checkStatusFirst ? await standardRooms.readBoardRoom(id, signal, previousClock) : undefined);
    const initialClock = latestServerClock(previousClock, initial?.clock);
    if (initial) {
      signal.throwIfAborted();
      if (observeStandardRoom(initial.data, initialClock, scope)) {
        const room = reconcileRoom?.(initial.data) ?? initial.data;
        onRoomRead?.({ data: room, clock: initialClock });
        return { status: 'finished', room };
      }
      onRoomRead?.({ data: initial.data, clock: initialClock });
    }

    const content = await loadStandardCards(id, signal, initialClock, onRetryLimit).then(
      (cards) => cards,
      (error: unknown) => ({ error }),
    );
    signal.throwIfAborted();
    if ('error' in content) {
      const { error } = content;
      // Если сервер попросил паузу, сверку статуса выполнит следующее чтение комнаты.
      if (isRoomUnavailable(error) || readRetryNotBefore(error) > performance.now()) throw error;
    }
    // Уточняем статус даже при сбое загрузки колоды: комната могла закрыться в это время.
    const latest = await standardRooms
      .readBoardRoom(id, signal, initialClock)
      .catch((error: unknown) => {
        signal.throwIfAborted();
        // Ошибка сверки статуса может прийти после ограничения колоды. Соблюдаем самую длинную паузу.
        throw 'error' in content ? preferredReadError(error, content.error) : error;
      });
    signal.throwIfAborted();
    const room = reconcileRoom?.(latest.data) ?? latest.data;
    const clock = latestServerClock(initialClock, latest.clock);
    onRoomRead?.({ data: room, clock });
    // Завершение подтверждается статусом комнаты или временем сервера. Оценка устройства только запускает сверку.
    if (observeStandardRoom(room, clock, scope)) return { status: 'finished', room };
    if ('error' in content) throw content.error;
    // У колоды и истории один набор подтверждённых голосов. Потерянный PATCH сверяем только с /me.
    const serverVotes = content.votes;
    const options = reconcileOptions?.(content.options) ?? content.options;
    const votes = rememberVotes?.({ options, votes: serverVotes }) ?? serverVotes;
    const deck = options.filter(({ id }) => !votes.has(id));
    return { status: 'open', room, clock, options, deck, votes, serverVotes };
  } catch (error) {
    if (isRoomUnavailable(error)) return { status: 'unavailable', error };
    throw error;
  }
}
