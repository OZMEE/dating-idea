import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  ApiContractError,
  openSocket,
  readRetryDelay,
  request,
  setAccessToken,
  subscribeSessionExpiration,
} from '../src/api';
import { profileApi } from '../src/profileApi';
import { gameRooms } from '../src/gameRooms';
import { roomsApi } from '../src/rooms';
import { confirmStandardRoomClosed, standardRooms } from '../src/standardRooms';
import { decodeRoomSnapshot } from '../src/useGameRoomConnection';
import { deferred } from './deferred';
import { initialRoom } from './gameRoomFixture';

const room = {
  id: 'room-1',
  owner_id: 'owner',
  title: 'Вечер',
  status: 'open',
  invite_code: 'ABC23456',
  created_at: '2026-12-01T10:00:00.000Z',
};

afterEach(() => {
  vi.unstubAllGlobals();
  setAccessToken('');
});

describe('API contracts', () => {
  it.each(['30', 'Tue, 01 Dec 2026 10:00:30 GMT'])('reads the Retry-After value %s', async (value) => {
    vi.useFakeTimers({ toFake: ['performance'] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { detail: 'Слишком много запросов' },
          { status: 429, headers: { Date: 'Tue, 01 Dec 2026 10:00:00 GMT', 'Retry-After': value } },
        ),
      ),
    );
    try {
      const error: unknown = await request('/rooms', z.array(z.string())).catch(
        (reason: unknown) => reason,
      );
      expect(error).toMatchObject({ status: 429, retryAt: 30_000 });
      expect(readRetryDelay(error, 1_000)).toBe(30_000);
      vi.advanceTimersByTime(29_500);
      expect(readRetryDelay(error, 1_000)).toBe(1_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the last server time for a write with an absolute Retry-After and no Date', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    vi.setSystemTime(new Date('2026-12-01T14:00:00Z'));
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(null, { headers: { Date: 'Tue, 01 Dec 2026 10:00:00 GMT' } }))
      .mockResolvedValueOnce(
        Response.json(null, {
          status: 503,
          headers: { 'Retry-After': 'Tue, 01 Dec 2026 10:00:30 GMT' },
        }),
      );
    vi.stubGlobal('fetch', fetch);
    try {
      await request('/rooms', z.null());
      vi.advanceTimersByTime(5_000);
      const error: unknown = await standardRooms
        .vote(room.id, 'option', 'like')
        .catch((reason: unknown) => reason);
      expect(readRetryDelay(error, 0)).toBe(25_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a server clock delivered by a request from a previous session', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    vi.setSystemTime(new Date('2026-12-01T14:00:00Z'));
    const delayed = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockReturnValueOnce(delayed.promise)
        .mockResolvedValueOnce(
          Response.json(null, {
            status: 503,
            headers: { 'Retry-After': 'Tue, 01 Dec 2026 14:00:07 GMT' },
          }),
        ),
    );
    try {
      setAccessToken('old-session');
      const previous = request('/rooms', z.null());
      setAccessToken('new-session');
      delayed.resolve(Response.json(null, { headers: { Date: 'Tue, 01 Dec 2026 10:00:00 GMT' } }));
      await previous;
      const error: unknown = await standardRooms
        .vote(room.id, 'option', 'like')
        .catch((reason: unknown) => reason);
      expect(readRetryDelay(error, 0)).toBe(7_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    'Комната закрыта, или срок голосование истёк',
    'Комната закрыта для вступления',
    'Нельзя добавлять варианты в закрытую комнату',
    'Нельзя изменять закрытую комнату',
    'Комната уже закрыта',
    'Только владелец может изменять комнату',
  ])('classifies the current develop room error %s', async (detail) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ detail }, { status: 400 })),
    );
    const error: unknown = await standardRooms.close(room.id).catch((reason: unknown) => reason);
    expect(confirmStandardRoomClosed('legacy:' + detail, error)).toBe(
      detail !== 'Только владелец может изменять комнату',
    );
  });

  it('rejects a successful response with a shape the screen cannot use', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ rooms: [] })),
    );
    await expect(request('/rooms', z.array(z.string()))).rejects.toMatchObject({
      name: 'ApiContractError',
      path: '/rooms',
      issues: [{ code: 'invalid_type', path: [] }],
    });
  });

  it('joins a standard room and maps a pass onto a server dislike', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(room, { headers: { Date: 'Tue, 01 Dec 2026 10:00:00 GMT' } }))
      .mockResolvedValueOnce(Response.json({ option_id: 'a', vote: 'dislike' }));
    vi.stubGlobal('fetch', fetch);
    await expect(roomsApi.join('ABC23456')).resolves.toMatchObject({
      kind: 'standard',
      room,
      clock: { time: Date.parse(room.created_at) },
    });
    await standardRooms.vote(room.id, 'a', 'pass');
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      '/api/v1/rooms/participants/join',
      expect.objectContaining({ body: '{"invite_code":"ABC23456"}' }),
    );
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      '/api/v1/rooms/room-1/swipes',
      expect.objectContaining({ body: '{"option_id":"a","vote":"dislike"}' }),
    );
  });

  it('rejects well-formed responses for a different room, card or vote', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...room, id: 'other' }))
      .mockResolvedValueOnce(Response.json({ room_id: 'other', winner: null }))
      .mockResolvedValueOnce(
        Response.json([{ room_id: 'other', id: 'card', title: 'Вариант', description: '' }]),
      )
      .mockResolvedValueOnce(Response.json({ option_id: 'other', vote: 'like' }))
      .mockResolvedValueOnce(Response.json({ option_id: 'card', vote: 'dislike' }))
      .mockResolvedValueOnce(
        Response.json({
          card: {
            id: 'other',
            kind: 'cinema',
            title: 'Фильм',
            description: '',
            tags: [],
            image: null,
            meta: '',
          },
          watched: true,
          created_at: room.created_at,
        }),
      );
    vi.stubGlobal('fetch', fetch);
    await expect(standardRooms.readBoardRoom(room.id)).rejects.toBeInstanceOf(ApiContractError);
    await expect(standardRooms.winner(room.id)).rejects.toBeInstanceOf(ApiContractError);
    await expect(standardRooms.options(room.id)).rejects.toBeInstanceOf(ApiContractError);
    await expect(standardRooms.vote(room.id, 'card', 'like')).rejects.toBeInstanceOf(ApiContractError);
    await expect(standardRooms.vote(room.id, 'card', 'like')).rejects.toBeInstanceOf(ApiContractError);
    await expect(profileApi.markWatched('card', true)).rejects.toBeInstanceOf(ApiContractError);
  });

  it('ignores malformed and incomplete WebSocket messages', () => {
    expect(decodeRoomSnapshot('malformed', 'room-1')).toEqual({
      ok: false,
      issues: [{ code: 'invalid_json', path: [] }],
    });
    expect(decodeRoomSnapshot(JSON.stringify({ id: 'room-1', revision: 1 }), 'room-1')).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.objectContaining({ path: ['status'] })]),
    });
  });

  it('reopens a room when the server rejects an existing participant joining again', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ detail: 'Вы уже состоите в этой комнате' }, { status: 400 }),
      )
      .mockResolvedValueOnce(Response.json([room]));
    vi.stubGlobal('fetch', fetch);
    await expect(roomsApi.join('ABC23456')).resolves.toEqual({ kind: 'standard', room });
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      '/api/v1/rooms',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it.each([true, false])(
    'checks membership after the join response is lost (member: %s)',
    async (member) => {
      const fetch = vi
        .fn()
        .mockRejectedValueOnce(new TypeError('Connection dropped'))
        .mockResolvedValueOnce(Response.json(member ? [room] : []));
      vi.stubGlobal('fetch', fetch);
      const signal = new AbortController().signal;
      const joined = roomsApi.join('ABC23456', signal);
      if (member) await expect(joined).resolves.toEqual({ kind: 'standard', room });
      else await expect(joined).rejects.toThrow('Не удалось связаться с сервером');
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch).toHaveBeenNthCalledWith(
        2,
        '/api/v1/rooms',
        expect.objectContaining({ method: 'GET' }),
      );
    },
  );

  it.each([404, 503])(
    'keeps a join error %s without an extra read during Retry-After',
    async (status) => {
      const fetch = vi.fn(async () =>
        Response.json({ detail: 'Вход пока недоступен.' }, { status, headers: { 'Retry-After': '30' } }),
      );
      vi.stubGlobal('fetch', fetch);
      await expect(roomsApi.join('ABC23456')).rejects.toMatchObject({
        status,
        message: 'Вход пока недоступен.',
      });
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  it.each(['standard', 'game'] as const)(
    'does not check membership with the next session after a lost %s join',
    async (kind) => {
      const delayed = deferred<Response>();
      const fetch = vi
        .fn()
        .mockReturnValueOnce(delayed.promise)
        .mockResolvedValueOnce(Response.json(kind === 'standard' ? [room] : [initialRoom]))
        .mockResolvedValueOnce(Response.json(initialRoom));
      vi.stubGlobal('fetch', fetch);
      setAccessToken('previous-session');
      const join =
        kind === 'standard'
          ? standardRooms.join(room.invite_code)
          : gameRooms.join(initialRoom.invite_code);
      const cancelled = expect(join).rejects.toMatchObject({ name: 'AbortError' });
      setAccessToken('next-session');
      delayed.resolve(Response.json({}, { status: 503 }));
      await cancelled;
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  it('abandons a game join if the session changes while membership is being checked', async () => {
    const membership = deferred<Response>();
    const checking = deferred<void>();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockImplementationOnce(() => {
        checking.resolve();
        return membership.promise;
      })
      .mockResolvedValueOnce(Response.json(initialRoom));
    vi.stubGlobal('fetch', fetch);
    setAccessToken('previous-session');
    const join = gameRooms.join(initialRoom.invite_code);
    const cancelled = expect(join).rejects.toMatchObject({ name: 'AbortError' });
    await checking.promise;
    setAccessToken('next-session');
    membership.resolve(Response.json([initialRoom]));
    await cancelled;
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('aborts the actual fetch when a screen cancels its request', async () => {
    const controller = new AbortController();
    const fetch = vi.fn(
      (_path: string, init: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const result = request('/rooms', z.array(z.string()), { signal: controller.signal });
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('reports a timeout if the headers arrive but the successful response body stalls', async () => {
    vi.useFakeTimers();
    const response = Response.json([]);
    const readBody = deferred<void>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_: string, init: RequestInit) => {
        vi.spyOn(response, 'json').mockImplementation(() => {
          readBody.resolve();
          return new Promise((_, reject) => {
            init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
          });
        });
        return response;
      }),
    );
    try {
      const read = request('/rooms', z.array(z.string()));
      const rejected = expect(read).rejects.toThrow('Сервер не ответил вовремя');
      await readBody.promise;
      await vi.advanceTimersByTimeAsync(30_000);
      await rejected;
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a late 401 from an older session and invalidates the current session only once', async () => {
    const oldResponse = deferred<Response>();
    const expired = vi.fn();
    const stop = subscribeSessionExpiration(expired);
    const denied = () => Response.json({ detail: 'Unauthorized' }, { status: 401 });
    const fetch = vi
      .fn()
      .mockReturnValueOnce(oldResponse.promise)
      .mockImplementation(async () => denied());
    vi.stubGlobal('fetch', fetch);
    try {
      setAccessToken('old-session');
      const oldRequest = request('/rooms', z.array(z.string()));
      setAccessToken('new-session');
      oldResponse.resolve(denied());
      await expect(oldRequest).rejects.toMatchObject({ status: 401 });
      expect(expired).not.toHaveBeenCalled();
      await expect(request('/rooms', z.array(z.string()))).rejects.toMatchObject({ status: 401 });
      expect(expired).toHaveBeenCalledTimes(1);
      await expect(request('/rooms', z.array(z.string()))).rejects.toMatchObject({ status: 401 });
      expect(fetch.mock.calls[2][1].headers.get('Authorization')).toBeNull();
      expect(expired).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });

  it('invalidates the same session when the WebSocket server closes with 4401', () => {
    const expired = vi.fn();
    const stop = subscribeSessionExpiration(expired);
    vi.stubGlobal('WebSocket', class extends EventTarget {});
    try {
      setAccessToken('current-session');
      const socket = openSocket('/game/rooms/a/live');
      socket.dispatchEvent(new CloseEvent('close', { code: 4401 }));
      expect(expired).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });

  it('closes a pending socket without sending credentials if its session changed before open', () => {
    const send = vi.fn();
    const close = vi.fn();
    vi.stubGlobal(
      'WebSocket',
      class extends EventTarget {
        send = send;
        close = close;
      },
    );
    setAccessToken('old-session');
    const stale = openSocket('/game/rooms/a/live');
    setAccessToken('new-session');
    stale.dispatchEvent(new Event('open'));
    expect(close).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    const current = openSocket('/game/rooms/a/live');
    current.dispatchEvent(new Event('open'));
    expect(send).toHaveBeenCalledExactlyOnceWith('new-session');
  });
});
