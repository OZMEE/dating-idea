import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, setAccessToken } from '../src/api';
import { BattleRound } from '../src/BattleRound';
import { battleWindow } from '../src/battleTiming';
import { gameRooms, type GameRoomSnapshot } from '../src/gameRooms';
import RoomPage from '../src/RoomPage';
import type { Battle, Room } from '../src/types';
import { VoteStoreProvider } from '../src/usePendingVote';
import { deferred } from './deferred';
import { battle, first, initialRoom, owner } from './gameRoomFixture';

beforeEach(() => {
  setAccessToken('');
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(initialRoom.created_at));
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('keeps the accepted battle choice after a stale reentry and opens voting for the next round', async () => {
  const room: Room = { ...initialRoom, status: 'battle', battle };
  const next = { ...room, revision: 3, battle: { ...battle, round: 2 } };
  const write = vi
    .spyOn(gameRooms, 'choose')
    .mockResolvedValueOnce({
      room: { ...room, revision: 2, battle: { ...battle, choice: first.id } },
    })
    .mockResolvedValueOnce({
      room: { ...next, revision: 4, battle: { ...next.battle, choice: battle.pair[1].id } },
    });
  const sockets: WebSocket[] = [];
  vi.spyOn(gameRooms, 'connect').mockImplementation(() => {
    const socket = { close: vi.fn() } as unknown as WebSocket;
    sockets.push(socket);
    return socket;
  });
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (open: boolean) =>
    root.render(
      <VoteStoreProvider>
        {open && <RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />}
      </VoteStoreProvider>,
    );
  const choices = () => container.querySelectorAll<HTMLButtonElement>('.battle-card');
  try {
    await act(async () => render(true));
    await act(async () => choices()[0]?.click());
    expect(write).toHaveBeenCalledExactlyOnceWith(room.id, 1, first.id);
    await act(async () => render(false));
    await act(async () => render(true));
    expect(choices()[0]?.classList.contains('selected')).toBe(true);
    expect(choices()[1]?.getAttribute('aria-disabled')).toBe('true');
    await act(async () => choices()[1]?.click());
    expect(write).toHaveBeenCalledOnce();

    await act(async () =>
      sockets[1].onmessage?.(new MessageEvent('message', { data: JSON.stringify(next) })),
    );
    expect(choices()[1]?.getAttribute('aria-disabled')).toBe('false');
    await act(async () => choices()[1]?.click());
    expect(write).toHaveBeenNthCalledWith(2, room.id, 2, battle.pair[1].id);
  } finally {
    await act(async () => root.unmount());
  }
});

it('retains the confirmed choice when two updates arrive before rendering the same battle round', async () => {
  const room: Room = { ...initialRoom, status: 'battle', battle };
  const socket = { close: vi.fn() } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  const write = vi.spyOn(gameRooms, 'choose');
  const container = document.createElement('div');
  const root = createRoot(container);
  const send = (snapshot: Room) =>
    socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(snapshot) }));
  const choices = () => container.querySelectorAll<HTMLButtonElement>('.battle-card');
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    await act(async () => {
      send({ ...room, revision: 2, battle: { ...battle, choice: first.id } });
      send({ ...room, revision: 3, title: 'Новый заголовок', battle });
    });
    expect(container.querySelector('h1')?.textContent).toBe('Новый заголовок');
    expect(container.querySelector('.battle-card.selected')).toBe(choices()[0]);
    expect(choices()[1]?.getAttribute('aria-disabled')).toBe('true');
    await act(async () => choices()[1]?.click());
    expect(write).not.toHaveBeenCalled();
    await act(async () => send({ ...room, revision: 4, battle: { ...battle, round: 2 } }));
    expect(container.querySelector('.battle-card.selected')).toBeNull();
    expect(choices()[0]?.getAttribute('aria-disabled')).toBe('false');
  } finally {
    await act(async () => root.unmount());
  }
});

it('checks an already expired round without Date and prevents a late vote', async () => {
  const room: Room = { ...initialRoom, status: 'battle', battle };
  vi.mocked(Date.now).mockReturnValue(Date.parse(battle.ends_at) + 1_000);
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  const read = vi.spyOn(gameRooms, 'get').mockResolvedValue({ room });
  const write = vi.spyOn(gameRooms, 'choose');
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    const option = container.querySelector<HTMLButtonElement>('.battle-card')!;
    expect(container.querySelector('.battle-time')?.textContent).toBe('0 с');
    expect(option.getAttribute('aria-disabled')).toBe('true');
    await act(async () => option.click());
    expect(write).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});

it('keeps the original vote available for verification when Date reopens the round', async () => {
  vi.useFakeTimers({
    toFake: ['performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  const start = Date.parse(initialRoom.created_at);
  vi.mocked(Date.now).mockReturnValue(start + 5_000);
  const room: Room = {
    ...initialRoom,
    status: 'battle',
    battle: { ...battle, ends_at: new Date(start + 30_000).toISOString() },
  };
  const check = deferred<GameRoomSnapshot>();
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  vi.spyOn(gameRooms, 'get').mockReturnValueOnce(check.promise).mockResolvedValue({ room });
  const choose = vi
    .spyOn(gameRooms, 'choose')
    .mockRejectedValueOnce(new Error('Ответ потерян.'))
    .mockResolvedValue({ room: { ...room, revision: 2, battle: { ...room.battle, choice: first.id } } });
  const container = document.createElement('div');
  const root = createRoot(container);
  const options = () => container.querySelectorAll<HTMLButtonElement>('.battle-card');
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    await act(async () => vi.advanceTimersByTimeAsync(24_000));
    await act(async () => options()[0].click());
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(container.querySelector('.battle-time')?.textContent).toBe('0 с');
    await act(async () =>
      check.resolve({ room, clock: { time: start + 25_000, receivedAt: performance.now() } }),
    );
    expect(container.querySelector('.battle-time')?.textContent).toBe('5 с');
    expect(options()[1].getAttribute('aria-disabled')).toBe('true');
    await act(async () => options()[1].click());
    expect(choose).toHaveBeenCalledExactlyOnceWith(room.id, 1, first.id);
    const retry = [...container.querySelectorAll('button')].find(
      ({ textContent }) => textContent?.trim() === 'Повторить тот же голос',
    );
    expect(retry).toBeDefined();
    await act(async () => retry?.click());
    expect(choose.mock.calls).toEqual([
      [room.id, 1, first.id],
      [room.id, 1, first.id],
    ]);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

it('reopens the estimated battle window when Date confirms time remains', async () => {
  vi.useFakeTimers({
    toFake: ['performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  const serverStart = Date.parse('2026-12-01T10:00:00Z');
  vi.mocked(Date.now).mockReturnValue(serverStart + 5_000);
  const room: Room = {
    ...initialRoom,
    status: 'battle',
    battle: { ...battle, ends_at: new Date(serverStart + 30_000).toISOString() },
  };
  const read = vi.spyOn(gameRooms, 'get').mockImplementation(async () => ({
    room,
    clock: { time: serverStart + performance.now(), receivedAt: performance.now() },
  }));
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    await act(async () => vi.advanceTimersByTimeAsync(25_000));
    expect(read).toHaveBeenCalledOnce();
    expect(container.querySelector('.battle-time')?.textContent).toBe('5 с');
    expect(container.querySelector('.battle-card')?.getAttribute('aria-disabled')).toBe('false');
    await act(async () => vi.advanceTimersByTimeAsync(4_999));
    expect(read).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(read).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.battle-card')?.getAttribute('aria-disabled')).toBe('true');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('allows voting in the final five seconds of a thirty-second round without Date', async () => {
  vi.useFakeTimers({
    toFake: ['performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  const start = Date.parse(initialRoom.created_at);
  const room: Room = {
    ...initialRoom,
    status: 'battle',
    battle: { ...battle, ends_at: new Date(start + 30_000).toISOString() },
  };
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  const read = vi.spyOn(gameRooms, 'get').mockResolvedValue({ room });
  const choose = vi.spyOn(gameRooms, 'choose').mockResolvedValue({
    room: { ...room, revision: 2, battle: { ...room.battle, choice: first.id } },
  });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    expect(container.querySelector('.battle-time')?.textContent).toBe('30 с');
    await act(async () => vi.advanceTimersByTimeAsync(26_000));
    expect(container.querySelector('.battle-time')?.textContent).toBe('4 с');
    expect(read).not.toHaveBeenCalled();
    await act(async () => container.querySelector<HTMLButtonElement>('.battle-card')?.click());
    expect(choose).toHaveBeenCalledExactlyOnceWith(room.id, 1, first.id);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

it('shows all thirty seconds of a round with a known server deadline', async () => {
  vi.useFakeTimers({
    toFake: ['performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  const serverStart = Date.parse('2026-12-01T10:00:00Z');
  const round = { ...battle, ends_at: new Date(serverStart + 30_000).toISOString() };
  const window = battleWindow(round, { time: serverStart, receivedAt: performance.now() })!;
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<BattleRound battle={round} window={window} busy={false} onChoice={vi.fn()} />),
    );
    expect(container.querySelector('.battle-time')?.textContent).toBe('30 с');
    expect(container.querySelector('progress')?.max).toBe(30);
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(container.querySelector('.battle-time')?.textContent).toBe('29 с');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

it('shares a battle Retry-After limit with socket reconnect and visibility reads', async () => {
  vi.useFakeTimers({
    toFake: ['performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  const room: Room = { ...initialRoom, status: 'battle', battle };
  const socket = { close: vi.fn() } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  const read = vi
    .spyOn(gameRooms, 'get')
    .mockImplementationOnce(async () => {
      throw new ApiError(429, 'Слишком много запросов.', performance.now() + 30_000);
    })
    .mockResolvedValue({ room });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    await act(async () =>
      socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(room) })),
    );
    await act(async () => vi.advanceTimersByTimeAsync(25_000));
    expect(read).toHaveBeenCalledOnce();
    await act(async () => {
      socket.onclose?.(new CloseEvent('close', { code: 1011 }));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(read).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('allows a new battle vote before the previous round settles and ignores the stale error', async () => {
  const previous = deferred<void>();
  const current = deferred<void>();
  const room: Room = { ...initialRoom, id: 'overlapping-rounds', status: 'battle', battle };
  const nextRound = { ...battle, round: 2, choice: null };
  const next = { ...room, revision: 2, battle: nextRound };
  const accepted = { ...next, revision: 3, battle: { ...nextRound, choice: first.id } };
  const socket = { close: vi.fn() } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  const read = vi.spyOn(gameRooms, 'get');
  const choose = vi
    .spyOn(gameRooms, 'choose')
    .mockImplementationOnce(async () => {
      await previous.promise;
      throw new ApiError(403, 'Раунд уже завершён.');
    })
    .mockImplementationOnce(async () => {
      await current.promise;
      return { room: accepted };
    });
  const container = document.createElement('div');
  const root = createRoot(container);
  const option = () => container.querySelector<HTMLButtonElement>('.battle-card');
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    await act(async () => option()?.click());
    expect(option()?.getAttribute('aria-disabled')).toBe('true');
    await act(async () =>
      socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(next) })),
    );
    expect(option()?.getAttribute('aria-disabled')).toBe('false');
    await act(async () => option()?.click());
    expect(choose.mock.calls).toEqual([
      [room.id, 1, first.id],
      [room.id, 2, first.id],
    ]);
    await act(async () => previous.resolve());
    expect(option()?.getAttribute('aria-disabled')).toBe('true');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(read).not.toHaveBeenCalled();
    await act(async () => current.resolve());
    expect(container.querySelector('.battle-card.selected')).toBe(option());
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it.each([false, true])(
  'reconciles an unconfirmed battle vote before allowing a repeat (already accepted: %s)',
  async (acceptedBeforeRetry) => {
    const room: Room = {
      ...initialRoom,
      id: 'unconfirmed-battle-' + acceptedBeforeRetry,
      status: 'battle',
      battle,
    };
    const accepted: Room = { ...room, revision: 2, battle: { ...battle, choice: first.id } };
    vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
    const read = vi
      .spyOn(gameRooms, 'get')
      .mockResolvedValueOnce({ room })
      .mockResolvedValue({ room: acceptedBeforeRetry ? accepted : room });
    const choose = vi
      .spyOn(gameRooms, 'choose')
      .mockRejectedValueOnce(new TypeError('Ответ потерян.'))
      .mockResolvedValue({ room: accepted });
    const container = document.createElement('div');
    const root = createRoot(container);
    const choices = () => container.querySelectorAll<HTMLButtonElement>('.battle-card');
    try {
      await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
      await act(async () => choices()[0]?.click());
      expect(read).toHaveBeenCalledOnce();
      expect(choices()[1]?.getAttribute('aria-disabled')).toBe('true');
      await act(async () => choices()[1]?.click());
      expect(choose).toHaveBeenCalledExactlyOnceWith(room.id, battle.round, first.id);

      const retry = [...container.querySelectorAll('button')].find(
        ({ textContent }) => textContent?.trim() === 'Повторить тот же голос',
      );
      expect(retry).toBeDefined();
      await act(async () => retry?.click());
      expect(read).toHaveBeenCalledTimes(2);
      const expected = [room.id, battle.round, first.id];
      expect(choose.mock.calls).toEqual(acceptedBeforeRetry ? [expected] : [expected, expected]);
      expect(container.querySelector('.battle-panel [role="status"]')?.textContent).toBe(
        'Голос принят. Ждём остальных.',
      );
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it('reads the result right after the first server clock confirms the round has ended', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const room: Room = { ...initialRoom, status: 'battle', battle };
  const socket = { close: vi.fn() } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  const read = vi
    .spyOn(gameRooms, 'get')
    .mockResolvedValueOnce({ room, clock: { time: Date.parse(battle.ends_at) + 1_000, receivedAt: 0 } })
    .mockResolvedValueOnce({
      room: { ...initialRoom, revision: 2, status: 'finished', reason: 'battle', winner: first },
    });
  const container = document.createElement('div');
  const root = createRoot(container);

  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    expect(read).not.toHaveBeenCalled();
    await act(async () => container.querySelector<HTMLButtonElement>('.resource-error button')?.click());
    expect(read).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Есть победитель!');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('allows voting until the server deadline even when the device clock is ahead', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date('2026-12-01T14:00:00Z'));
  const clock = { time: Date.parse('2026-12-01T10:00:00Z'), receivedAt: performance.now() };
  const container = document.createElement('div');
  const root = createRoot(container);
  const onChoice = vi.fn();
  const window = battleWindow(battle, clock)!;
  try {
    await act(async () =>
      root.render(<BattleRound battle={battle} window={window} busy={false} onChoice={onChoice} />),
    );
    const option = container.querySelector('button')!;
    expect(container.querySelector('.battle-time')?.textContent).toBe('25 с');
    expect(option.getAttribute('aria-disabled')).toBe('false');
    await act(async () => option.click());
    expect(onChoice).toHaveBeenCalledExactlyOnceWith(1, first);
    await act(async () => vi.advanceTimersByTimeAsync(25_000));
    expect(container.querySelector('.battle-time')?.textContent).toBe('0 с');
    expect(option.getAttribute('aria-disabled')).toBe('true');
    await act(async () =>
      root.render(
        <BattleRound
          battle={battle}
          window={battleWindow(battle, undefined, window)!}
          busy={false}
          onChoice={onChoice}
        />,
      ),
    );
    expect(container.querySelector('.battle-time')?.textContent).toBe('0 с');
    expect(option.getAttribute('aria-disabled')).toBe('true');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

it('keeps focus and announces the choice and the next battle round', async () => {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const onChoice = vi.fn();
  const render = (busy: boolean, selection: Battle = battle) =>
    root.render(
      <BattleRound
        battle={selection}
        window={battleWindow(selection)!}
        busy={busy}
        onChoice={onChoice}
      />,
    );

  try {
    await act(async () => render(false));
    const option = container.querySelector('button')!;
    option.focus();
    await act(async () => option.click());
    await act(async () => render(true));
    expect(document.activeElement).toBe(option);
    expect(option.getAttribute('aria-disabled')).toBe('true');
    await act(async () => option.click());
    expect(onChoice).toHaveBeenCalledExactlyOnceWith(1, first);

    await act(async () => render(false, { ...battle, choice: first.id }));
    expect(document.activeElement).toBe(option);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      'Голос принят. Ждём остальных.',
    );
    expect(option.getAttribute('aria-disabled')).toBe('true');
    const next: Battle = {
      ...battle,
      round: 2,
      pair: [
        { ...first, id: 'third', title: 'Третий вариант' },
        { ...first, id: 'fourth', title: 'Четвёртый вариант' },
      ],
    };
    await act(async () => render(false, next));
    expect(document.activeElement).toBe(option);
    expect(option.textContent).toBe(next.pair[0].title);
    expect(option.getAttribute('aria-disabled')).toBe('false');
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Раунд 2');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([true, false])(
  'uses bounded reads at the end of a battle and allows a manual retry (Date available: %s)',
  async (hasClock) => {
    vi.useFakeTimers({
      toFake: ['performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    const room: Room = { ...initialRoom, status: 'battle', battle };
    const clock = hasClock
      ? { time: Date.parse('2026-12-01T10:00:00Z'), receivedAt: performance.now() }
      : undefined;
    const socket = { close: vi.fn() } as unknown as WebSocket;
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const read = vi.spyOn(gameRooms, 'get').mockImplementation(async () => ({
      room,
      clock: clock && {
        time: clock.time + performance.now() - clock.receivedAt,
        receivedAt: performance.now(),
      },
    }));
    const choose = vi.spyOn(gameRooms, 'choose');
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room, clock }} user={owner} goHome={vi.fn()} />),
      );
      expect(container.querySelector('.resource-error button')?.textContent?.trim()).toBe(
        hasClock ? undefined : 'Обновить комнату',
      );
      await act(async () => {
        socket.onmessage?.call(socket, new MessageEvent('message', { data: JSON.stringify(room) }));
        await vi.advanceTimersByTimeAsync(24_999);
      });
      expect(read).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(4_000));
      expect(read).toHaveBeenCalledTimes(3);
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        'Итоги раунда пока недоступны.',
      );
      const option = container.querySelector<HTMLButtonElement>('.battle-card');
      expect(option?.getAttribute('aria-disabled')).toBe('true');
      await act(async () => option?.click());
      expect(choose).not.toHaveBeenCalled();

      read.mockResolvedValueOnce({
        room: { ...initialRoom, revision: 2, status: 'finished', reason: 'battle', winner: first },
      });
      await act(async () =>
        container.querySelector<HTMLButtonElement>('.resource-error button')?.click(),
      );
      expect(read).toHaveBeenCalledTimes(4);
      expect(container.textContent).toContain('Есть победитель!');
      expect(container.querySelector('[role="alert"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it('receives the battle result through the idle check after its fast retries are exhausted', async () => {
  vi.useFakeTimers({
    toFake: ['performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  const room: Room = { ...initialRoom, status: 'battle', battle };
  const socket = { close: vi.fn() } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  const read = vi.spyOn(gameRooms, 'get').mockRejectedValue(new ApiError(503, 'Временный сбой.'));
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    await act(async () =>
      socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(room) })),
    );
    await act(async () => vi.advanceTimersByTimeAsync(28_000));
    expect(read).toHaveBeenCalledTimes(3);
    expect(container.textContent).toContain('Итоги раунда пока недоступны.');
    read.mockResolvedValue({
      room: { ...initialRoom, revision: 2, status: 'finished', reason: 'battle', winner: first },
    });
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(read).toHaveBeenCalledTimes(4);
    expect(container.textContent).toContain('Есть победитель!');
    expect(container.textContent).not.toContain('Итоги раунда пока недоступны.');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
