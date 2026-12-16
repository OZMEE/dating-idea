import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { errorMessage, isRoomUnavailable, readRetryNotBefore } from './api';
import { createRoom } from './createRoom';
import { scheduleDeadline } from './dates';
import { readRoomInvite, roomLocation } from './invitations';
import { roomsApi, type OpenRoom } from './rooms';
import type { RoomCreation } from './roomPaths';
import type { Mode } from './types';
import { UnconfirmedWriteError } from './verifyWrite';

const roomLocationEvent = 'room-location-change';
const roomFromHomeKey = 'vmesteRoomFromHome';

function currentInvite() {
  return readRoomInvite(new URL(location.href));
}

function subscribeToRoomLocation(onChange: () => void) {
  const events = ['hashchange', 'popstate', roomLocationEvent];
  for (const event of events) window.addEventListener(event, onChange);
  return () => {
    for (const event of events) window.removeEventListener(event, onChange);
  };
}

export function useRoomInvite() {
  return useSyncExternalStore(subscribeToRoomLocation, currentInvite);
}

function writeRoomLocation(code?: string, push = false) {
  const { pathname, search, hash } = roomLocation(new URL(location.href), code);
  const relative = pathname + search + hash;
  if (relative === location.pathname + location.search + location.hash) return;
  if (push) {
    history.pushState(
      { ...history.state, [roomFromHomeKey]: currentInvite() ? undefined : code },
      '',
      relative,
    );
  } else {
    history.replaceState(history.state, '', relative);
  }
  // pushState и replaceState не отправляют события навигации сами.
  window.dispatchEvent(new Event(roomLocationEvent));
}

export type RoomDialog = { kind: 'join'; code?: string } | { kind: 'create'; mode: Mode };
type OpenRequest = (signal: AbortSignal) => Promise<OpenRoom>;
type Source = 'invite' | 'manual';

export function useRoomNavigation() {
  const invite = useRoomInvite();
  const [room, setRoom] = useState<OpenRoom>();
  const [dialog, setDialog] = useState<RoomDialog>();
  const [pending, setPending] = useState<Source>();
  const [error, setError] = useState('');
  const [joinError, setJoinError] = useState('');
  const [joinRetryAt, setJoinRetryAt] = useState(0);
  const joinLimit = useRef<{ retryAt: number; reason: unknown }>(undefined);
  const active = useRef<{ controller: AbortController; invite: string } | undefined>(undefined);
  const returning = useRef(false);
  const opened = room?.room.invite_code === invite ? room : undefined;
  // Приглашение известно до запуска эффекта. В это время главная уже ждёт входа в комнату.
  const inviteDialog = dialog?.kind === 'join' && dialog.code === invite;
  const joiningInvite = Boolean(invite && !opened && !inviteDialog);

  const cancel = useCallback(() => {
    active.current?.controller.abort();
    active.current = undefined;
    setPending(undefined);
  }, []);

  const enter = useCallback(
    async (request: OpenRequest, source: Source, reportError: (message: string) => void = setError) => {
      if (active.current) return;
      const operation = { controller: new AbortController(), invite: currentInvite() };
      active.current = operation;
      setPending(source);
      setError('');
      setJoinError('');

      try {
        const nextRoom = await request(operation.controller.signal);
        // Навигация может смениться раньше, чем эффект успеет отменить старый запрос.
        if (operation.controller.signal.aborted || currentInvite() !== operation.invite) return;
        setRoom(nextRoom);
        setDialog(undefined);
        const code = nextRoom.room.invite_code;
        // Исправленный код заменяет неудачную ссылку. Отдельная запись нужна при входе с обычного экрана.
        writeRoomLocation(code, source === 'manual' && !operation.invite);
        window.scrollTo(0, 0);
      } catch (reason) {
        if (!operation.controller.signal.aborted && currentInvite() === operation.invite) {
          reportError(errorMessage(reason));
        }
      } finally {
        if (active.current === operation) {
          active.current = undefined;
          setPending(undefined);
        }
      }
    },
    [],
  );

  const joinRoom = useCallback(async (code: string, signal: AbortSignal) => {
    const limit = joinLimit.current;
    if (limit && limit.retryAt > performance.now()) throw limit.reason;
    try {
      return await roomsApi.join(code, signal);
    } catch (reason) {
      const retryAt = readRetryNotBefore(reason);
      // Пауза относится ко входу в комнаты и сохраняется при смене кода или раздела.
      if (!signal.aborted && retryAt > performance.now()) {
        joinLimit.current = { retryAt, reason };
        setJoinRetryAt(retryAt);
      }
      throw reason;
    }
  }, []);

  useEffect(() => {
    if (!joinRetryAt) return;
    return scheduleDeadline(
      () => joinRetryAt - performance.now(),
      () => setJoinRetryAt(0),
    );
  }, [joinRetryAt]);

  useEffect(() => {
    returning.current = false;
    if (active.current && active.current.invite !== invite) cancel();
    if (!invite) {
      setRoom(undefined);
      setDialog((current) => (current?.kind === 'join' && current.code ? undefined : current));
      // Кнопка браузера «Назад» закрывает приглашение вместе с ошибкой этой ссылки.
      setError('');
      setJoinError('');
      return;
    }
    if (opened) return;

    // Новая ссылка может открыться в той же вкладке. Возврат к прежней комнате требует свежей проверки доступа.
    setRoom(undefined);
    setDialog(undefined);
    void enter(
      (signal) => joinRoom(invite, signal),
      'invite',
      (message) => {
        setDialog({ kind: 'join', code: invite });
        setError(message);
      },
    );
  }, [invite, opened, cancel, enter, joinRoom]);

  useEffect(
    () => () => {
      active.current?.controller.abort();
      active.current = undefined;
    },
    [],
  );

  function leave() {
    if (returning.current) return;
    cancel();
    setDialog(undefined);
    setError('');
    setJoinError('');
    // У комнаты, открытой из списка или формы, предыдущая запись уже ведёт на экран приложения.
    // Для прямой ссылки предыдущая запись может вести за пределы приложения.
    if (invite && history.state?.[roomFromHomeKey] === invite && history.length > 1) {
      returning.current = true;
      history.back();
      return;
    }
    setRoom(undefined);
    writeRoomLocation();
  }

  function showDialog(next: RoomDialog) {
    setError('');
    setDialog(next);
  }

  function closeDialog() {
    if (active.current) return;
    if (dialog?.kind === 'join' && dialog.code && !opened) writeRoomLocation();
    setDialog(undefined);
    setError('');
  }

  return {
    opened,
    joiningInvite,
    dialog,
    pending,
    error,
    joinError,
    joinBlocked: joinRetryAt > 0,
    leave,
    showDialog,
    closeDialog,
    openRoom: (id: string, onUnavailable: (id: string) => void) =>
      enter(async (signal) => {
        try {
          return await roomsApi.get(id, signal);
        } catch (error) {
          if (!signal.aborted && isRoomUnavailable(error)) onUnavailable(id);
          throw error;
        }
      }, 'manual'),
    create: (draft: RoomCreation, onMatchingRoom: () => void, startNew?: boolean) =>
      enter(async (signal) => {
        try {
          return await createRoom(draft, signal, startNew);
        } catch (error) {
          if (
            !signal.aborted &&
            error instanceof UnconfirmedWriteError &&
            error.observation === 'found'
          ) {
            onMatchingRoom();
          }
          throw error;
        }
      }, 'manual'),
    join: (code: string) => enter((signal) => joinRoom(code, signal), 'manual'),
    joinFromHome: (code: string) => enter((signal) => joinRoom(code, signal), 'manual', setJoinError),
  };
}
