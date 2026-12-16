import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { setAccessToken } from '../src/api';
import { App } from '../src/App';
import { gameRooms } from '../src/gameRooms';
import { roomsApi } from '../src/rooms';
import { battle, first, initialRoom, owner } from './gameRoomFixture';

vi.hoisted(() => vi.stubEnv('VITE_ROOM_API', 'game'));

vi.mock('../src/auth', () => ({
  authMode: 'vk',
  signIn: async () => ({ id: 'owner', name: 'Организатор', username: 'owner', avatar: null }),
}));

beforeEach(() => setAccessToken(''));

it('keeps waiting for Retry-After when retrying taste statistics or returning to Profile', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const tastes = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ detail: 'Пауза 30 секунд.' }, { status: 429, headers: { 'Retry-After': '30' } }),
    )
    .mockImplementation(async () =>
      Response.json({ cinema: [{ name: 'Комедия', count: 2 }], places: [] }),
    );
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (url === '/api/v1/game/rooms') return Response.json([]);
    if (url === '/api/v1/game/profile/tastes') return tastes();
    throw new Error('Неожиданный маршрут API.');
  });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const click = (text: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find(({ textContent }) => textContent?.trim() === text)
      ?.click();
  try {
    await act(async () => root.render(<App />));
    await act(async () => click('Профиль'));
    expect(container.textContent).toContain('Пауза 30 секунд.');
    await act(async () => click('Повторить'));
    expect(tastes).toHaveBeenCalledOnce();
    await act(async () => click('Главная'));
    await act(async () => click('Профиль'));
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(tastes).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(tastes).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Комедия');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    history.replaceState(null, '', '/');
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('keeps the game write pause when the player opens the room again by invite', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const room = { ...initialRoom, id: 'rate-limited-vote', status: 'voting', deck: [first], total: 1 };
  const sendVote = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ detail: 'Пауза 30 секунд.' }, { status: 429, headers: { 'Retry-After': '30' } }),
    )
    .mockImplementation(async () => Response.json({ ...room, deck: [], done: 1, revision: 2 }));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (url === '/api/v1/game/rooms') return Response.json([room]);
    if (url === '/api/v1/game/rooms/join') return Response.json(room);
    if (url === '/api/v1/game/rooms/' + room.id + '/swipes') return sendVote();
    throw new Error('Неожиданный маршрут API.');
  });
  vi.spyOn(gameRooms, 'connect').mockImplementation(() => ({ close: vi.fn() }) as unknown as WebSocket);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const like = () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click();
  history.replaceState(null, '', '/#room=ABC234');
  try {
    await act(async () => root.render(<App />));
    await act(async () => like());
    expect(sendVote).toHaveBeenCalledOnce();
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>('nav button')]
        .find(({ textContent }) => textContent?.trim() === 'Главная')
        ?.click(),
    );
    await act(async () => {
      history.replaceState(null, '', '/#room=ABC234');
      window.dispatchEvent(new Event('hashchange'));
    });
    expect(container.querySelector('.vote-button.like')).not.toBeNull();
    await act(async () => like());
    expect(sendVote).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    await act(async () => like());
    expect(sendVote).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    history.replaceState(null, '', '/');
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('uses the game list server clock when the room response has no Date header', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const time = Date.parse(battle.ends_at) - 25_000;
  vi.setSystemTime(time + 4 * 3_600_000);
  const room = { ...initialRoom, status: 'battle', battle };
  const readRoom = vi.fn(async () => Response.json(room));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (url === '/api/v1/game/rooms') {
      return Response.json([room], { headers: { Date: new Date(time).toUTCString() } });
    }
    if (url === '/api/v1/game/rooms/' + room.id) return readRoom();
    throw new Error('Неожиданный маршрут API.');
  });
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () => container.querySelector<HTMLButtonElement>('.active-room')?.click());
    expect(container.querySelector('.battle-time')?.textContent).toBe('25 с');
    expect(container.querySelector('.battle-card')?.getAttribute('aria-disabled')).toBe('false');
    expect(readRoom).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    history.replaceState(null, '', '/');
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('uses the previous game list clock for an absolute Retry-After with no Date header', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'] });
  const time = Date.parse(initialRoom.created_at);
  vi.setSystemTime(time + 4 * 3_600_000);
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json([], { headers: { Date: new Date(time).toUTCString() } }))
    .mockResolvedValueOnce(
      Response.json(
        {},
        {
          status: 429,
          headers: { 'Retry-After': new Date(time + 30_000).toUTCString() },
        },
      ),
    );
  try {
    const signal = new AbortController().signal;
    const { clock } = await roomsApi.list(signal);
    expect(clock).toEqual({ time, receivedAt: 0 });
    await expect(roomsApi.list(signal, { previousClock: clock })).rejects.toMatchObject({
      status: 429,
      retryAt: 30_000,
    });
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each(['voting', 'finished'] as const)(
  'keeps the known game result in History and on reentry when the server returns %s',
  async (staleStatus) => {
    const voting = { ...initialRoom, status: 'voting' as const, deck: [first], total: 1 };
    const result = {
      ...voting,
      revision: 2,
      status: 'finished' as const,
      deck: [],
      reason: 'match' as const,
      winner: first,
      finished_at: '2026-12-01T10:15:00Z',
    };
    const lagged = { ...voting, status: staleStatus };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (url === '/api/v1/game/rooms') return Response.json([lagged]);
      if (url === '/api/v1/game/rooms/join') return Response.json(voting);
      if (url === '/api/v1/game/rooms/' + voting.id) return Response.json(lagged);
      throw new Error('Неожиданный маршрут API.');
    });
    const socket = { close: vi.fn() } as unknown as WebSocket;
    const connect = vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    history.replaceState(null, '', '/#room=ABC234');
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      await act(async () => root.render(<App />));
      await act(async () =>
        socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(result) })),
      );
      expect(container.querySelector('.match-dialog h2')?.textContent).toBe('Это мэтч!');
      await act(async () =>
        container.querySelector<HTMLButtonElement>('.match-dialog .primary')?.click(),
      );
      await act(async () =>
        [...container.querySelectorAll<HTMLButtonElement>('nav button')]
          .find(({ textContent }) => textContent?.trim() === 'История')
          ?.click(),
      );
      const row = container.querySelector<HTMLButtonElement>('.history-row')!;
      expect(row.textContent).toContain('Победитель · ' + first.title);
      expect(row.querySelector('.badge')?.textContent).toBe('Мэтч');
      expect(row.textContent).not.toContain('Создана');
      await act(async () => row.click());
      expect(container.querySelector('.result-panel .winner-card h3')?.textContent).toBe(first.title);
      expect(container.querySelector('.match-dialog')).toBeNull();
      expect(container.querySelector('.vote-button')).toBeNull();
      expect(connect).toHaveBeenCalledOnce();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      history.replaceState(null, '', '/');
      vi.restoreAllMocks();
    }
  },
);

it('retains a finished game first seen in the list when later reads return voting', async () => {
  const voting = { ...initialRoom, status: 'voting' as const, revision: 3, deck: [first], total: 1 };
  const result = {
    ...voting,
    status: 'finished' as const,
    revision: 2,
    deck: [],
    reason: 'score' as const,
    winner: first,
    finished_at: '2026-12-01T10:15:00Z',
  };
  let listRoom: typeof result | typeof voting = result;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (url === '/api/v1/game/rooms') return Response.json([listRoom]);
    if (url === '/api/v1/game/rooms/' + voting.id) return Response.json(voting);
    throw new Error('Неожиданный маршрут API.');
  });
  const connect = vi
    .spyOn(gameRooms, 'connect')
    .mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const openTab = (title: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('nav button')]
      .find(({ textContent }) => textContent?.trim() === title)
      ?.click();
  try {
    await act(async () => root.render(<App />));
    listRoom = voting;
    await act(async () => openTab('История'));
    const entry = container.querySelector<HTMLButtonElement>('.history-row');
    expect(entry?.textContent).toContain('Победитель · ' + first.title);
    await act(async () => entry?.click());
    expect(container.querySelector('.result-panel .winner-card h3')?.textContent).toBe(first.title);
    expect(container.querySelector('.vote-button')).toBeNull();
    expect(connect).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  }
});

it('opens a game invitation through the app and renders weighted voting controls', async () => {
  const room = {
    ...initialRoom,
    status: 'voting',
    participants: [{ ...owner, status: 'voting' }],
    deck: [first],
    total: 1,
  };
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (url === '/api/v1/game/rooms') return Response.json([]);
    if (url === '/api/v1/game/rooms/join') return Response.json(room);
    throw new Error('Неожиданный маршрут API.');
  });
  const socket = { close: vi.fn() } as unknown as WebSocket;
  const connect = vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  history.replaceState(null, '', '/#room=ABC234');
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () =>
      socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(room) })),
    );
    expect(fetch).toHaveBeenCalledWith(
      '/api/v1/game/rooms/join',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(connect).toHaveBeenCalledExactlyOnceWith(room.id);
    expect(container.querySelector('h1')?.textContent).toBe(room.title);
    expect(container.textContent).toContain('Суперлайк');
    expect(container.textContent).not.toContain('Подключаем обновления комнаты…');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    history.replaceState(null, '', '/');
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
});

it('only reads the room list for membership verification while a direct invite is opening', async () => {
  const paths: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    paths.push(String(url));
    if (url === '/api/v1/game/rooms/join') return Response.json({}, { status: 503 });
    if (url === '/api/v1/game/rooms') return Response.json([initialRoom]);
    if (url === '/api/v1/game/rooms/' + initialRoom.id) return Response.json(initialRoom);
    throw new Error('Неожиданный маршрут API.');
  });
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  history.replaceState(null, '', '/#room=ABC234');
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(container.querySelector('h1')?.textContent).toBe(initialRoom.title);
    expect(paths).toEqual([
      '/api/v1/game/rooms/join',
      '/api/v1/game/rooms',
      '/api/v1/game/rooms/' + initialRoom.id,
    ]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  }
});
