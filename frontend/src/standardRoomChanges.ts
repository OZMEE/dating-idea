import type { ApiError } from './api';
import type { StandardRoom } from './standardRooms';
import type { Card } from './types';

export type StandardClosureState = 'sending' | 'checking';

type RoomChange =
  | { kind: 'title'; title: string }
  | { kind: 'option'; option: Card }
  | { kind: 'closure-state'; state?: StandardClosureState }
  | { kind: 'closure'; room: StandardRoom };
type TitleSource = 'room' | 'list';

interface RoomRetryLimits {
  read: { current: number };
  write?: ApiError;
}

export function createStandardRoomChanges() {
  const titles = new Map<string, { saved: string; replaced: Set<string>; pending: Set<TitleSource> }>();
  const confirmedTitleWrites = new Map<string, number>();
  const options = new Map<string, Map<string, Card>>();
  const closures = new Map<string, StandardClosureState>();
  const retryLimits = new Map<string, RoomRetryLimits>();
  const listeners = new Set<(roomId: string, change: RoomChange) => void>();
  let version = 0;
  let titleWriteSequence = 0;

  function publish(roomId: string, change: RoomChange) {
    version++;
    listeners.forEach((listener) => listener(roomId, change));
  }

  function titleForSource(id: string, title: string, source: TitleSource) {
    const change = titles.get(id);
    return change?.pending.has(source) && change.replaced.has(title) ? change.saved : title;
  }

  function reconcileTitle(id: string, title: string, source: TitleSource) {
    const change = titles.get(id);
    if (!change?.pending.has(source)) return title;
    // Устаревшее название заменяем до сверки конкретного источника. Новый внешний заголовок принимаем.
    if (title !== change.saved && change.replaced.has(title)) return change.saved;
    change.pending.delete(source);
    if (!change.pending.size) titles.delete(id);
    return title;
  }

  return {
    getVersion: () => version,
    retryLimits(roomId: string) {
      // Поздний ответ предыдущего экрана может отложить сверку уже открытой заново комнаты.
      const limits = retryLimits.get(roomId) ?? { read: { current: 0 } };
      retryLimits.set(roomId, limits);
      return limits;
    },
    subscribe(listener: (roomId: string, change: RoomChange) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    beginTitleWrite(before: StandardRoom) {
      const sequence = ++titleWriteSequence;
      return (saved: StandardRoom) => {
        // Запрос живёт дольше экрана. Поздний ответ не должен затереть более новое подтверждённое сохранение.
        if (sequence < (confirmedTitleWrites.get(saved.id) ?? 0)) return;
        confirmedTitleWrites.set(saved.id, sequence);
        const replaced = titles.get(saved.id)?.replaced ?? new Set<string>();
        replaced.add(before.title);
        titles.set(saved.id, { saved: saved.title, replaced, pending: new Set(['room', 'list']) });
        publish(saved.id, { kind: 'title', title: saved.title });
      };
    },
    displayTitle(id: string, title: string, source: TitleSource = 'room') {
      return titleForSource(id, title, source);
    },
    reconcileListTitle(id: string, title: string) {
      return reconcileTitle(id, title, 'list');
    },
    reconcileRoom(room: StandardRoom) {
      const title = reconcileTitle(room.id, room.title, 'room');
      return title === room.title ? room : { ...room, title };
    },
    closureState: (id: string) => closures.get(id),
    setClosureState(id: string, state?: StandardClosureState) {
      // Блокировка отправки и незавершённая сверка относятся к комнате, а не к её экрану.
      if (closures.get(id) === state) return;
      if (state) closures.set(id, state);
      else closures.delete(id);
      publish(id, { kind: 'closure-state', state });
    },
    rememberClosure(room: StandardRoom) {
      closures.delete(room.id);
      publish(room.id, { kind: 'closure', room });
    },
    rememberOption(roomId: string, option: Card) {
      const pending = options.get(roomId) ?? new Map<string, Card>();
      pending.set(option.id, option);
      options.set(roomId, pending);
      publish(roomId, { kind: 'option', option });
    },
    reconcileOptions(roomId: string, listed: Card[]) {
      const pending = options.get(roomId);
      if (!pending) return listed;
      // После появления ID серверный список снова определяет, есть ли вариант в комнате.
      for (const { id } of listed) pending.delete(id);
      if (!pending.size) {
        options.delete(roomId);
        return listed;
      }
      return [...listed, ...pending.values()];
    },
  };
}

export type StandardRoomChanges = ReturnType<typeof createStandardRoomChanges>;
