import { useEffect, useEffectEvent, useState } from 'react';
import { contractIssues, type ContractIssue } from './api';
import { roomSchema } from './contracts';
import { scheduleDeadline } from './dates';
import { gameRooms, type GameRoomSnapshot } from './gameRooms';
import type { Room } from './types';
import type { BattleRecoveryStatus } from './useBattleRecovery';
import type { RefreshGameRoom } from './useGameRoom';

const FIRST_SNAPSHOT_TIMEOUT_MS = 8_000;
const FIRST_RECONNECT_DELAY_MS = 750;
const MAX_RECONNECT_DELAY_MS = 8_000;
const STABLE_CONNECTION_MS = 10_000;
const ROOM_IDLE_REFRESH_MS = 30_000;

type DecodedRoomSnapshot = { ok: true; room: Room } | { ok: false; issues: ContractIssue[] };

export function decodeRoomSnapshot(data: unknown, roomId: string): DecodedRoomSnapshot {
  if (typeof data !== 'string') return { ok: false, issues: [{ code: 'invalid_frame_type', path: [] }] };
  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch {
    return { ok: false, issues: [{ code: 'invalid_json', path: [] }] };
  }
  const parsed = roomSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, issues: contractIssues(parsed.error) };
  if (parsed.data.id !== roomId) {
    return { ok: false, issues: [{ code: 'unexpected_room', path: ['id'] }] };
  }
  return { ok: true, room: parsed.data };
}

interface RoomConnectionOptions {
  roomId: string;
  live: boolean;
  currentSignal: () => AbortSignal | undefined;
  nextAutomaticReadAt: () => number;
  refreshRoom: RefreshGameRoom;
  onSnapshot: (snapshot: GameRoomSnapshot) => boolean;
  onUnavailable: () => void;
  battleRecovery?: BattleRecoveryStatus;
}

export function useGameRoomConnection({
  roomId,
  live,
  currentSignal,
  nextAutomaticReadAt,
  refreshRoom,
  onSnapshot,
  onUnavailable,
  battleRecovery,
}: RoomConnectionOptions) {
  const [status, setStatus] = useState<'connecting' | 'connected'>('connecting');
  const checkingBattleResult = useEffectEvent(() => battleRecovery === 'checking');

  useEffect(() => {
    const lifetimeSignal = currentSignal();
    if (!live || !lifetimeSignal || lifetimeSignal.aborted) return;
    const signal = lifetimeSignal;
    let socket: WebSocket | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let firstSnapshot: ReturnType<typeof setTimeout> | undefined;
    let cancelIdleCheck: (() => void) | undefined;
    let idleGeneration = 0;
    let lastSocketRevision: number | undefined;
    let reconnectDelay = FIRST_RECONNECT_DELAY_MS;
    let acceptedAt: number | undefined;
    let nextDisconnectReadAt = 0;
    let reportedProtocolError = false;

    function releaseSocket(close: boolean) {
      clearTimeout(firstSnapshot);
      cancelIdleCheck?.();
      idleGeneration++;
      if (socket) {
        socket.onclose = null;
        socket.onmessage = null;
        if (close) socket.close();
        socket = undefined;
      }
    }

    function stop() {
      clearTimeout(reconnect);
      reconnect = undefined;
      releaseSocket(true);
    }

    function reconnectSocket() {
      setStatus('connecting');
      if (navigator.onLine === false) return;
      // Начальный кадр подтверждает протокол. Пауза сбрасывается, когда принятый поток продержался дольше.
      if (acceptedAt !== undefined && performance.now() - acceptedAt >= STABLE_CONNECTION_MS) {
        reconnectDelay = FIRST_RECONNECT_DELAY_MS;
      }
      reconnect = setTimeout(() => {
        reconnect = undefined;
        connect();
      }, reconnectDelay);
      reconnectDelay = Math.min(MAX_RECONNECT_DELAY_MS, reconnectDelay * 2);
    }

    function canReadInBackground() {
      return !signal.aborted && navigator.onLine !== false && document.visibilityState !== 'hidden';
    }

    async function readInBackground(quietSocket?: WebSocket) {
      if (!canReadInBackground()) return;
      try {
        const result = await refreshRoom();
        if (
          !signal.aborted &&
          quietSocket &&
          socket === quietSocket &&
          lastSocketRevision !== undefined &&
          (result.status === 'updated' || result.status === 'stale') &&
          result.snapshot.room.status !== 'finished' &&
          result.snapshot.room.revision > lastSocketRevision
        ) {
          // HTTP увидел изменение, которое живое соединение не доставило. Возобновляем поток событий.
          releaseSocket(true);
          reconnectSocket();
        }
      } catch {
        // Ручное обновление покажет ошибку. Ограничение запросов уже учтено в refreshRoom.
      }
    }

    function checkVisibleRoom() {
      if (!canReadInBackground()) return;
      if (!socket && reconnect === undefined) connect();
      void readInBackground(socket);
    }

    function recoverAfterOnline() {
      if (!canReadInBackground()) return;
      // Возврат сети отменяет уже назначенную паузу переподключения. HTTP по-прежнему учитывает Retry-After.
      clearTimeout(reconnect);
      reconnect = undefined;
      checkVisibleRoom();
    }

    function pauseWhileOffline() {
      if (signal.aborted) return;
      // Браузер может оставить старый сокет открытым. После смены сети подключаем новый.
      stop();
      reconnectDelay = FIRST_RECONNECT_DELAY_MS;
      setStatus('connecting');
    }

    function recoverAfterDisconnect() {
      if (signal.aborted) return;
      // Серия коротких соединений не должна порождать отдельный HTTP-запрос на каждый обрыв.
      const now = performance.now();
      if (canReadInBackground() && now >= Math.max(nextDisconnectReadAt, nextAutomaticReadAt())) {
        nextDisconnectReadAt = now + MAX_RECONNECT_DELAY_MS;
        void readInBackground();
      }
      reconnectSocket();
    }

    function scheduleIdleCheck(connection: WebSocket) {
      cancelIdleCheck?.();
      const generation = ++idleGeneration;
      const nextRead = Math.max(performance.now() + ROOM_IDLE_REFRESH_MS, nextAutomaticReadAt());
      // Открытый сокет не гарантирует доставку снимков. Сверяемся, если долго нет обновлений.
      cancelIdleCheck = scheduleDeadline(
        () => nextRead - performance.now(),
        () => {
          // Быстрые повторы сами сверяют итоги. После их исчерпания фоновая проверка снова читает комнату.
          const check = checkingBattleResult() ? Promise.resolve() : readInBackground(connection);
          void check.finally(() => {
            if (!signal.aborted && socket === connection && generation === idleGeneration) {
              scheduleIdleCheck(connection);
            }
          });
        },
      );
    }

    function connect() {
      if (signal.aborted || navigator.onLine === false) return;
      lastSocketRevision = undefined;
      acceptedAt = undefined;
      let connection: WebSocket;
      try {
        connection = gameRooms.connect(roomId);
      } catch {
        // Браузер может отказать до создания сокета, тогда событие close не придёт.
        recoverAfterDisconnect();
        return;
      }
      socket = connection;
      // Сервер присылает начальное состояние. После этого в комнате без изменений сообщений может не быть.
      firstSnapshot = setTimeout(() => connection.close(), FIRST_SNAPSHOT_TIMEOUT_MS);
      connection.onmessage = (event) => {
        if (signal.aborted) return;
        const incoming = decodeRoomSnapshot(event.data, roomId);
        if (!incoming.ok) {
          if (import.meta.env.DEV && !reportedProtocolError) {
            console.warn('Некорректный снимок комнаты из WebSocket.', incoming.issues);
            reportedProtocolError = true;
          }
          setStatus('connecting');
          connection.close();
          return;
        }
        reportedProtocolError = false;
        // Устаревший кадр не подтверждает, что сервер снова присылает актуальное состояние.
        if (!onSnapshot({ room: incoming.room })) return;
        clearTimeout(firstSnapshot);
        setStatus('connected');
        acceptedAt ??= performance.now();
        // Повторы текущего кадра не откладывают сверку состояния комнаты.
        if (lastSocketRevision === undefined || incoming.room.revision > lastSocketRevision) {
          lastSocketRevision = incoming.room.revision;
          scheduleIdleCheck(connection);
        }
      };
      connection.onclose = (event) => {
        if (socket !== connection) return;
        releaseSocket(false);
        if (signal.aborted) return;
        if ([4401, 4404].includes(event.code)) {
          onUnavailable();
          return;
        }
        recoverAfterDisconnect();
      };
    }

    signal.addEventListener('abort', stop, { once: true });
    document.addEventListener('visibilitychange', checkVisibleRoom);
    window.addEventListener('online', recoverAfterOnline);
    window.addEventListener('offline', pauseWhileOffline);
    connect();
    return () => {
      signal.removeEventListener('abort', stop);
      document.removeEventListener('visibilitychange', checkVisibleRoom);
      window.removeEventListener('online', recoverAfterOnline);
      window.removeEventListener('offline', pauseWhileOffline);
      stop();
    };
  }, [currentSignal, live, nextAutomaticReadAt, onSnapshot, onUnavailable, refreshRoom, roomId]);

  return status;
}
