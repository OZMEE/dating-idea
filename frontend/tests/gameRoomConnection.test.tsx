import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, setAccessToken } from '../src/api';
import { gameRooms } from '../src/gameRooms';
import RoomPage from '../src/RoomPage';
import type { Room } from '../src/types';
import { useGameRoom } from '../src/useGameRoom';
import { deferred } from './deferred';
import { battle, first, initialRoom, owner } from './gameRoomFixture';

beforeEach(() => setAccessToken(''));

it('opens the latest battle round even when reentry returns an older voting snapshot', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const time = Date.parse(battle.ends_at) - 25_000;
  vi.setSystemTime(time);
  const voting: Room = { ...initialRoom, status: 'voting', deck: [first], total: 1 };
  const finalRound: Room = { ...voting, revision: 3, status: 'battle', battle: { ...battle, round: 2 } };
  const firstSocket = { close: vi.fn() } as unknown as WebSocket;
  const secondSocket = { close: vi.fn() } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValueOnce(firstSocket).mockReturnValue(secondSocket);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<RoomPage key="first" initial={{ room: voting }} user={owner} goHome={vi.fn()} />),
    );
    await act(async () =>
      firstSocket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(finalRound) })),
    );
    expect(container.querySelector('.battle-time')?.textContent).toBe('25 с');
    await act(async () => root.render(null));
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    await act(async () =>
      root.render(
        <RoomPage
          key="second"
          initial={{ room: { ...voting, revision: 4 } }}
          user={owner}
          goHome={vi.fn()}
        />,
      ),
    );
    expect(container.querySelector('.battle-time')?.textContent).toBe('20 с');
    expect(container.textContent).toContain('Раунд 2');
    expect(container.querySelector('.vote-button')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('replaces an offline socket when the tab becomes visible after the network returns', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  let online = true;
  let visibility: DocumentVisibilityState = 'visible';
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  const firstSocket = { close: vi.fn() } as unknown as WebSocket;
  const secondSocket = { close: vi.fn() } as unknown as WebSocket;
  const connect = vi
    .spyOn(gameRooms, 'connect')
    .mockReturnValueOnce(firstSocket)
    .mockReturnValue(secondSocket);
  const read = vi.spyOn(gameRooms, 'get').mockResolvedValue({ room: initialRoom });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<RoomPage initial={{ room: initialRoom }} user={owner} goHome={vi.fn()} />),
    );
    await act(async () =>
      firstSocket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(initialRoom) })),
    );
    online = false;
    await act(async () => window.dispatchEvent(new Event('offline')));
    expect(firstSocket.close).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('Подключаем обновления комнаты…');
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(connect).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();

    visibility = 'hidden';
    online = true;
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(connect).toHaveBeenCalledOnce();
    visibility = 'visible';
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(connect).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledOnce();
    await act(async () =>
      secondSocket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(initialRoom) })),
    );
    expect(container.textContent).not.toContain('Подключаем обновления комнаты…');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each([5, 6])(
  'keeps the finished game visible when an older read arrives with revision %s',
  async (revision) => {
    const room: Room = { ...initialRoom, revision: 5, status: 'voting', deck: [first], total: 1 };
    const finished: Room = { ...room, status: 'finished', deck: [], reason: 'score', winner: first };
    const pending = deferred<{ room: Room }>();
    const socket = { close: vi.fn() } as unknown as WebSocket;
    const connect = vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const read = vi.spyOn(gameRooms, 'get').mockReturnValue(pending.promise);
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
      await act(async () =>
        [...container.querySelectorAll('button')]
          .find((button) => button.textContent?.trim() === 'Обновить комнату')
          ?.click(),
      );
      expect(read).toHaveBeenCalledOnce();
      await act(async () =>
        socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(finished) })),
      );
      expect(container.querySelector('.result-panel h2')?.textContent).toBe('Есть победитель!');
      await act(async () => pending.resolve({ room: { ...room, revision } }));
      expect(container.querySelector('.result-panel h2')?.textContent).toBe('Есть победитель!');
      expect(container.querySelector('.vote-button')).toBeNull();
      expect(connect).toHaveBeenCalledOnce();
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it.each([null, 'empty'] as const)(
  'keeps the winner when a late finished snapshot reports %s',
  async (reason) => {
    const room: Room = { ...initialRoom, status: 'voting', deck: [first], total: 1 };
    const result: Room = {
      ...room,
      revision: 2,
      status: 'finished',
      deck: [],
      winner: first,
      reason: 'score',
      finished_at: '2026-12-02T10:15:00Z',
    };
    const reply = deferred<{ room: Room }>();
    const socket = { close: vi.fn() } as unknown as WebSocket;
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const read = vi.spyOn(gameRooms, 'get').mockReturnValue(reply.promise);
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
      const refresh = [...container.querySelectorAll('button')].find(
        ({ textContent }) => textContent?.trim() === 'Обновить комнату',
      );
      await act(async () => refresh?.click());
      expect(read).toHaveBeenCalledOnce();
      await act(async () =>
        socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(result) })),
      );
      const date = container.querySelector('.room-subtitle')?.textContent;
      await act(async () =>
        reply.resolve({
          room: {
            ...result,
            revision: 3,
            title: 'Новое название',
            finished_at: null,
            winner: null,
            reason,
          },
        }),
      );
      expect(container.querySelector('h1')?.textContent).toBe('Новое название');
      expect(container.querySelector('.room-subtitle')?.textContent).toBe(date);
      expect(container.querySelector('.result-panel h2')?.textContent).toBe('Есть победитель!');
      expect(container.querySelector('.winner-card h3')?.textContent).toBe(first.title);
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it.each(['lobby', 'voting', 'previous round'] as const)(
  'ignores a newer numbered snapshot that returns a final round to %s',
  async (obsoleteState) => {
    const active: Room = {
      ...initialRoom,
      revision: 5,
      status: 'battle',
      battle: { ...battle, round: 2, choice: first.id },
    };
    const obsolete: Room =
      obsoleteState === 'previous round'
        ? { ...active, revision: 6, battle }
        : { ...active, revision: 6, status: obsoleteState, battle: null };
    const socket = { close: vi.fn() } as unknown as WebSocket;
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const read = vi.spyOn(gameRooms, 'get').mockResolvedValue({ room: obsolete });
    const container = document.createElement('div');
    const root = createRoot(container);
    const clock = { time: Date.parse(battle.ends_at) - 25_000, receivedAt: performance.now() };
    function Probe() {
      const state = useGameRoom({ room: active, clock });
      return (
        <>
          <output>
            {[state.room.status, state.room.battle?.round, state.room.battle?.choice].join(':')}
          </output>
          <button onClick={() => void state.refreshRoom()}>Обновить</button>
        </>
      );
    }
    const progress = () => container.querySelector('output')?.textContent;
    try {
      await act(async () => root.render(<Probe />));
      await act(async () => container.querySelector('button')?.click());
      expect(read).toHaveBeenCalledOnce();
      expect(progress()).toBe('battle:2:' + first.id);
      await act(async () =>
        socket.onmessage?.(
          new MessageEvent('message', {
            data: JSON.stringify({ ...obsolete, revision: 7 }),
          }),
        ),
      );
      expect(progress()).toBe('battle:2:' + first.id);
      await act(async () =>
        socket.onmessage?.(
          new MessageEvent('message', {
            data: JSON.stringify({ ...active, revision: 8, battle: { ...battle, round: 3 } }),
          }),
        ),
      );
      expect(progress()).toBe('battle:3:');
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it('keeps manual refresh inside the room Retry-After window', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  const read = vi
    .spyOn(gameRooms, 'get')
    .mockRejectedValueOnce(new ApiError(429, 'Повторите через 30 секунд.', 30_000))
    .mockResolvedValue({ room: initialRoom });
  const container = document.createElement('div');
  const root = createRoot(container);
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((element) => element.textContent?.trim() === label);
  try {
    await act(async () =>
      root.render(<RoomPage initial={{ room: initialRoom }} user={owner} goHome={vi.fn()} />),
    );
    await act(async () => button('Обновить комнату')?.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Повторите через 30 секунд.',
    );
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    await act(async () => button('Повторить обновление')?.click());
    expect(read).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    await act(async () => button('Повторить обновление')?.click());
    expect(read).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('keeps the room usable when the browser refuses to open a WebSocket', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const socket = { close: vi.fn() } as unknown as WebSocket;
  const initial = { ...initialRoom, participants: [{ ...owner, status: 'waiting' as const }] };
  const room = {
    ...initial,
    revision: 2,
    participants: [{ ...owner, status: 'ready' as const }],
  };
  const connect = vi
    .spyOn(gameRooms, 'connect')
    .mockImplementationOnce(() => {
      throw new DOMException('WebSocket blocked by the browser', 'SecurityError');
    })
    .mockReturnValue(socket);
  const read = vi.spyOn(gameRooms, 'get').mockResolvedValue({ room });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<RoomPage initial={{ room: initial }} user={owner} goHome={vi.fn()} />),
    );
    expect(read).toHaveBeenCalledOnce();
    expect(container.querySelector<HTMLButtonElement>('.start-area .primary')?.disabled).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(749));
    expect(connect).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(connect).toHaveBeenCalledTimes(2);
    await act(async () =>
      socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(room) })),
    );
    expect(container.textContent).not.toContain('Подключаем обновления комнаты…');
    expect(read).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each(['manual', 'idle'] as const)(
  'refreshes silent lobby readiness through %s recovery',
  async (trigger) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const guest = { id: 'guest', name: 'Участник', avatar: null, status: 'waiting' as const };
    const lobby = {
      ...initialRoom,
      participants: [{ ...owner, status: 'ready' as const }, guest],
      participant_count: 2,
    };
    const close = vi.fn();
    const socket = { close } as unknown as WebSocket;
    const connect = vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const read = vi.spyOn(gameRooms, 'get').mockResolvedValue({
      room: {
        ...lobby,
        revision: 2,
        participants: [lobby.participants[0], { ...guest, status: 'ready' }],
      },
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
      );
      await act(async () =>
        socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(lobby) })),
      );
      const start = container.querySelector<HTMLButtonElement>('.start-area .primary')!;
      expect(start.disabled).toBe(true);
      if (trigger === 'idle') {
        await act(async () => vi.advanceTimersByTimeAsync(29_999));
        expect(read).not.toHaveBeenCalled();
        await act(async () => vi.advanceTimersByTimeAsync(1));
      } else {
        await act(async () =>
          container.querySelector<HTMLButtonElement>('.lobby-actions button:last-child')?.click(),
        );
      }
      expect(read).toHaveBeenCalledExactlyOnceWith(lobby.id, expect.any(AbortSignal), undefined);
      expect(start.disabled).toBe(false);
      if (trigger === 'idle') {
        expect(close).toHaveBeenCalledOnce();
        await act(async () => vi.advanceTimersByTimeAsync(750));
        expect(connect).toHaveBeenCalledTimes(2);
      } else {
        expect(close).not.toHaveBeenCalled();
      }
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it.each([false, true])(
  'waits for a current first socket snapshot before reporting a connection (caught up: %s)',
  async (caughtUp) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const close = vi.fn(() => socket.onclose?.(new CloseEvent('close', { code: 1000 })));
    const socket = { close } as unknown as WebSocket;
    const live: Room = { ...initialRoom, revision: 50 };
    const send = (revision: number) =>
      socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify({ ...live, revision }) }));
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const read = vi.spyOn(gameRooms, 'get').mockResolvedValue({
      room: { ...live, revision: 51, status: 'finished', reason: 'score', winner: first },
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: live }} user={owner} goHome={vi.fn()} />),
      );
      await act(async () => send(1));
      expect(container.textContent).toContain('Подключаем обновления комнаты…');
      await act(async () => vi.advanceTimersByTimeAsync(7_999));
      await act(async () => send(caughtUp ? 50 : 2));
      expect(read).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(container.textContent).not.toContain('Подключаем обновления комнаты…');
      expect(close).toHaveBeenCalledTimes(caughtUp ? 0 : 1);
      expect(read).toHaveBeenCalledTimes(caughtUp ? 0 : 1);
      if (!caughtUp) expect(container.textContent).toContain('Есть победитель!');
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it('keeps the idle check on time when the socket falls behind a manually refreshed room', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const socket = { close: vi.fn() } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  const room = { ...initialRoom, revision: 50 };
  const read = vi
    .spyOn(gameRooms, 'get')
    .mockResolvedValueOnce({ room: { ...room, revision: 52 } })
    .mockResolvedValueOnce({
      room: { ...room, revision: 53, status: 'finished', reason: 'score', winner: first },
    });
  const container = document.createElement('div');
  const root = createRoot(container);
  const send = (revision: number) =>
    socket.onmessage?.(
      new MessageEvent('message', {
        data: JSON.stringify({ ...room, revision }),
      }),
    );
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    await act(async () => send(50));
    const button = [...container.querySelectorAll('button')].find(
      ({ textContent }) => textContent?.trim() === 'Обновить комнату',
    );
    await act(async () => button?.click());
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    await act(async () => send(51));
    await act(async () => vi.advanceTimersByTimeAsync(9_999));
    expect(read).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(read).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Есть победитель!');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each([false, true])(
  'reconnects immediately when the browser comes online (read limited: %s)',
  async (limited) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const firstSocket = { close: vi.fn() } as unknown as WebSocket;
    const secondSocket = { close: vi.fn() } as unknown as WebSocket;
    const connect = vi
      .spyOn(gameRooms, 'connect')
      .mockReturnValueOnce(firstSocket)
      .mockReturnValue(secondSocket);
    const updated = { ...initialRoom, revision: 2, title: 'Сеть восстановлена' };
    const read = vi
      .spyOn(gameRooms, 'get')
      .mockRejectedValueOnce(
        limited ? new ApiError(429, 'Пауза 30 секунд.', 30_000) : new Error('Нет сети.'),
      )
      .mockResolvedValue({ room: updated });
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: initialRoom }} user={owner} goHome={vi.fn()} />),
      );
      await act(async () => firstSocket.onclose?.(new CloseEvent('close', { code: 1006 })));
      expect(connect).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledOnce();
      await act(async () => window.dispatchEvent(new Event('online')));
      expect(connect).toHaveBeenCalledTimes(2);
      expect(read).toHaveBeenCalledTimes(limited ? 1 : 2);
      await act(async () =>
        secondSocket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(updated) })),
      );
      await act(async () => vi.advanceTimersByTimeAsync(750));
      expect(connect).toHaveBeenCalledTimes(2);
      expect(container.querySelector('h1')?.textContent).toBe(updated.title);
      expect(container.textContent).not.toContain('Подключаем обновления комнаты…');
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it('backs off after short-lived sockets and resets the delay after an established connection', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const sockets = Array.from({ length: 5 }, () => ({ close: vi.fn() }) as unknown as WebSocket);
  const room = { ...initialRoom, revision: 50 };
  const connect = vi.spyOn(gameRooms, 'connect');
  for (const socket of sockets) connect.mockReturnValueOnce(socket);
  const read = vi.spyOn(gameRooms, 'get').mockResolvedValue({ room });
  const container = document.createElement('div');
  const root = createRoot(container);
  const send = (socket: WebSocket, revision: number) =>
    socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify({ ...room, revision }) }));
  const disconnect = (socket: WebSocket) => socket.onclose?.(new CloseEvent('close', { code: 1011 }));
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    const shortConnections = [
      { socket: sockets[0], revision: 1, delay: 750 },
      { socket: sockets[1], revision: 50, delay: 1_500 },
      { socket: sockets[2], revision: 2, delay: 3_000 },
    ];
    for (const [index, { socket, revision, delay }] of shortConnections.entries()) {
      await act(async () => {
        send(socket, revision);
        disconnect(socket);
      });
      await act(async () => vi.advanceTimersByTimeAsync(delay - 1));
      expect(connect).toHaveBeenCalledTimes(index + 1);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(connect).toHaveBeenCalledTimes(index + 2);
    }
    expect(read).toHaveBeenCalledOnce();

    await act(async () => send(sockets[3], 50));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    await act(async () => disconnect(sockets[3]));
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(749));
    expect(connect).toHaveBeenCalledTimes(4);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(connect).toHaveBeenCalledTimes(5);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('honors an absolute Retry-After without Date using a previous server clock', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const time = Date.parse(initialRoom.created_at);
  vi.setSystemTime(time + 4 * 3_600_000);
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementationOnce(async () =>
      Response.json(
        { detail: 'Пауза 30 секунд' },
        {
          status: 429,
          headers: { 'Retry-After': new Date(time + 30_000).toUTCString() },
        },
      ),
    )
    .mockImplementation(async () => Response.json(initialRoom));
  const container = document.createElement('div');
  const root = createRoot(container);
  const returnToRoom = () => document.dispatchEvent(new Event('visibilitychange'));
  try {
    await act(async () =>
      root.render(
        <RoomPage
          initial={{ room: initialRoom, clock: { time, receivedAt: 0 } }}
          user={owner}
          goHome={vi.fn()}
        />,
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(500));
    await act(async () => returnToRoom());
    await act(async () => vi.advanceTimersByTimeAsync(29_499));
    await act(async () => returnToRoom());
    expect(fetch).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    await act(async () => returnToRoom());
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('reconnects when a foreground read shows an update the current socket missed', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const socket = { close: vi.fn() } as unknown as WebSocket;
  const next = { close: vi.fn() } as unknown as WebSocket;
  const connect = vi.spyOn(gameRooms, 'connect').mockReturnValueOnce(socket).mockReturnValue(next);
  const room = { ...initialRoom, revision: 1 };
  const newer = { ...room, revision: 2, title: 'Комната после сверки' };
  const read = vi.spyOn(gameRooms, 'get').mockResolvedValue({ room: newer });
  const container = document.createElement('div');
  const root = createRoot(container);
  const send = (target: WebSocket, snapshot: Room) =>
    target.onmessage?.(new MessageEvent('message', { data: JSON.stringify(snapshot) }));
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    await act(async () => send(socket, room));
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(read).toHaveBeenCalledOnce();
    expect(socket.close).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(750));
    expect(connect).toHaveBeenCalledTimes(2);
    await act(async () =>
      send(next, { ...newer, revision: 3, status: 'finished', reason: 'score', winner: first }),
    );
    expect(container.textContent).toContain('Есть победитель!');
    expect(read).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each([403, 404])('stops reconnecting when an HTTP probe returns %s', async (status) => {
  vi.useFakeTimers();
  const socket = { close: vi.fn() } as unknown as WebSocket;
  const connect = vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  const get = vi.spyOn(gameRooms, 'get').mockRejectedValue(new ApiError(status, 'Нет доступа'));

  function Probe() {
    const { connection } = useGameRoom({ room: initialRoom });
    return <output>{connection}</output>;
  }

  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => {
      socket.onclose?.call(socket, new CloseEvent('close', { code: 1001 }));
    });
    expect(container.textContent).toBe('unavailable');
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(connect).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('reports a stopped connection and closes the socket after the room finishes', async () => {
  const close = vi.fn();
  const socket = { close } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  function Probe() {
    const { connection } = useGameRoom({ room: initialRoom });
    return <output>{connection}</output>;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  async function send(room: Room) {
    await act(async () => {
      socket.onmessage?.call(socket, new MessageEvent('message', { data: JSON.stringify(room) }));
    });
  }

  try {
    await act(async () => root.render(<Probe />));
    expect(container.textContent).toBe('connecting');
    await send(initialRoom);
    expect(container.textContent).toBe('connected');
    await send({ ...initialRoom, revision: 2, status: 'finished' });
    expect(container.textContent).toBe('stopped');
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});
