import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, setAccessToken } from '../src/api';
import { gameRooms, type GameRoomSnapshot } from '../src/gameRooms';
import RoomPage from '../src/RoomPage';
import type { Room } from '../src/types';
import { VoteStoreProvider } from '../src/usePendingVote';
import { deferred } from './deferred';
import { battle, first, initialRoom, owner } from './gameRoomFixture';

beforeEach(() => setAccessToken(''));

it('keeps accepted swipes and the used superlike after reopening a room with an older deck', async () => {
  const second = battle.pair[1];
  const voting: Room = {
    ...initialRoom,
    status: 'voting',
    deck: [first, second],
    total: 2,
  };
  const voted = { ...voting, revision: 2, deck: [second], done: 1, superlike_used: true };
  const write = vi
    .spyOn(gameRooms, 'vote')
    .mockResolvedValueOnce({ room: voted })
    .mockResolvedValueOnce({ room: { ...voted, revision: 3, deck: [], done: 2 } });
  vi.spyOn(gameRooms, 'connect').mockImplementation(() => ({ close: vi.fn() }) as unknown as WebSocket);
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (open: boolean) =>
    root.render(
      <VoteStoreProvider>
        {open && <RoomPage initial={{ room: voting }} user={owner} goHome={vi.fn()} />}
      </VoteStoreProvider>,
    );
  const card = () => container.querySelector('.swipe-card h3')?.textContent;
  try {
    await act(async () => render(true));
    await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.super')?.click());
    expect(write).toHaveBeenCalledExactlyOnceWith(voting.id, first.id, 'superlike');
    await act(async () => render(false));
    await act(async () => render(true));
    expect(card()).toBe(second.title);
    expect(container.querySelector('progress')?.value).toBe(1);
    const superlike = container.querySelector<HTMLButtonElement>('.vote-button.super')!;
    expect(superlike.getAttribute('aria-disabled')).toBe('true');
    await act(async () => superlike.click());
    expect(write).toHaveBeenCalledOnce();
    await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
    expect(write).toHaveBeenNthCalledWith(2, voting.id, second.id, 'like');
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it.each([false, true])(
  'keeps the used superlike from server snapshots (reopened: %s)',
  async (reopened) => {
    const room: Room = { ...initialRoom, status: 'voting', deck: [first], total: 1 };
    const socket = { close: vi.fn() } as unknown as WebSocket;
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const write = vi.spyOn(gameRooms, 'vote');
    const container = document.createElement('div');
    const root = createRoot(container);
    const render = (open: boolean) =>
      root.render(
        <VoteStoreProvider>
          {open && <RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />}
        </VoteStoreProvider>,
      );
    const send = (snapshot: Room) =>
      socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(snapshot) }));
    try {
      await act(async () => render(true));
      await act(async () => {
        send({ ...room, revision: 2, superlike_used: true });
        if (!reopened) send({ ...room, revision: 3, title: 'Обновлённое название' });
      });
      if (reopened) {
        await act(async () => render(false));
        await act(async () => render(true));
      } else {
        expect(container.querySelector('h1')?.textContent).toBe('Обновлённое название');
      }
      const superlike = container.querySelector<HTMLButtonElement>('.vote-button.super')!;
      expect(superlike.getAttribute('aria-disabled')).toBe('true');
      expect(container.querySelector('.vote-button.like')?.getAttribute('aria-disabled')).toBe('false');
      await act(async () => superlike.click());
      expect(write).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it.each(['waiting', 'stale'] as const)(
  'allows the next swipe after a confirmed write while the follow-up read is %s',
  async (followUp) => {
    const second = battle.pair[1];
    const room: Room = {
      ...initialRoom,
      status: 'voting',
      revision: 3,
      deck: [first, second],
      total: 2,
    };
    const obsolete = { ...room, revision: 2 };
    const readReply = deferred<GameRoomSnapshot>();
    const read = vi.spyOn(gameRooms, 'get').mockReturnValue(readReply.promise);
    const write = vi
      .spyOn(gameRooms, 'vote')
      .mockResolvedValueOnce({ room: { ...obsolete, deck: [second], done: 1, superlike_used: true } })
      .mockResolvedValueOnce({
        room: { ...room, revision: 4, deck: [], done: 2, superlike_used: true },
      });
    vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
    const container = document.createElement('div');
    const root = createRoot(container);
    vi.useFakeTimers();
    try {
      await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
      await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.super')?.click());
      if (followUp === 'stale') await act(async () => readReply.resolve({ room: obsolete }));
      await act(async () => vi.advanceTimersByTimeAsync(250));

      expect(read).toHaveBeenCalledOnce();
      expect(container.querySelector('.swipe-card h3')?.textContent).toBe(second.title);
      expect(container.querySelector('progress')?.value).toBe(1);
      expect(container.querySelector('.vote-button.super')?.getAttribute('aria-disabled')).toBe('true');
      const like = container.querySelector<HTMLButtonElement>('.vote-button.like')!;
      expect(like.getAttribute('aria-disabled')).toBe('false');
      await act(async () => like.click());
      expect(write.mock.calls).toEqual([
        [room.id, first.id, 'superlike'],
        [room.id, second.id, 'like'],
      ]);
      await act(async () => readReply.resolve({ room: obsolete }));
      await act(async () => vi.advanceTimersByTimeAsync(250));
      expect(container.textContent).toContain('Вы проголосовали');
    } finally {
      await act(async () => root.unmount());
      readReply.resolve({ room: obsolete });
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it.each([false, true])(
  'discards a retry when a fresh game snapshot marks the superlike used (on retry: %s)',
  async (onRetry) => {
    const voting: Room = {
      ...initialRoom,
      id: 'spent-superlike-' + onRetry,
      status: 'voting',
      deck: [first],
      total: 1,
    };
    const used = { ...voting, revision: 2, superlike_used: true };
    vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
    vi.spyOn(gameRooms, 'get')
      .mockResolvedValueOnce({ room: onRetry ? voting : used })
      .mockResolvedValue({ room: used });
    const vote = vi.spyOn(gameRooms, 'vote').mockRejectedValue(new TypeError('Ответ потерян.'));
    const container = document.createElement('div');
    const root = createRoot(container);
    const retry = () =>
      [...container.querySelectorAll('button')].find(
        ({ textContent }) => textContent?.trim() === 'Повторить тот же голос',
      );
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: voting }} user={owner} goHome={vi.fn()} />),
      );
      await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.super')?.click());
      if (onRetry) {
        expect(retry()).toBeDefined();
        await act(async () => retry()?.click());
      }
      expect(retry()).toBeUndefined();
      expect(vote).toHaveBeenCalledExactlyOnceWith(voting.id, first.id, 'superlike');
      expect(container.querySelector('.vote-button.super')?.getAttribute('aria-disabled')).toBe('true');
      expect(container.querySelector('.vote-button.like')?.getAttribute('aria-disabled')).toBe('false');
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it('keeps focus during retry and ignores a stale HTTP snapshot after the card disappears over WebSocket', async () => {
  const second = battle.pair[1];
  const room: Room = {
    ...initialRoom,
    id: 'later-socket',
    status: 'voting',
    deck: [first, second],
    total: 2,
  };
  const older = { ...room, revision: 2 };
  const latest = { ...room, revision: 3, deck: [second], done: 1, superlike_used: true };
  const reply = deferred<GameRoomSnapshot>();
  const socket = { close: vi.fn() } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  vi.spyOn(gameRooms, 'get').mockResolvedValueOnce({ room: older }).mockReturnValueOnce(reply.promise);
  const write = vi.spyOn(gameRooms, 'vote').mockRejectedValue(new TypeError('Ответ потерян.'));
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find(({ textContent }) => textContent?.trim() === label);
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    await act(async () => button('Суперлайк')?.click());
    const retry = button('Повторить тот же голос')!;
    retry.focus();
    await act(async () => retry.click());
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute('aria-disabled')).toBe('true');

    await act(async () =>
      socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(latest) })),
    );
    expect(document.activeElement).toBe(retry);
    expect(container.querySelector('.swipe-card h3')?.textContent).toBe(second.title);
    await act(async () => reply.resolve({ room: older }));
    expect(write).toHaveBeenCalledExactlyOnceWith(room.id, first.id, 'superlike');
    expect(button('Повторить тот же голос')).toBeUndefined();
    expect(document.activeElement).toBe(container.querySelector('h1'));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  }
});

it('keeps the original vote pending when its retry read is older than the accepted room snapshot', async () => {
  const room: Room = { ...initialRoom, status: 'voting', revision: 2, deck: [first], total: 1 };
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  const read = vi
    .spyOn(gameRooms, 'get')
    .mockResolvedValueOnce({ room })
    .mockResolvedValueOnce({ room: { ...room, revision: 1 } })
    .mockResolvedValue({ room });
  const write = vi
    .spyOn(gameRooms, 'vote')
    .mockRejectedValueOnce(new Error('Ответ потерян.'))
    .mockResolvedValue({ room: { ...room, revision: 3, deck: [], done: 1 } });
  const container = document.createElement('div');
  const root = createRoot(container);
  const retry = () =>
    [...container.querySelectorAll('button')].find(
      ({ textContent }) => textContent?.trim() === 'Повторить тот же голос',
    );
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
    expect(read).toHaveBeenCalledOnce();
    await act(async () => retry()?.click());
    expect(write).toHaveBeenCalledExactlyOnceWith(room.id, first.id, 'like');
    expect(container.textContent).toContain('Состояние комнаты ещё не обновилось.');
    expect(retry()).toBeDefined();
    await act(async () => retry()?.click());
    expect(write.mock.calls).toEqual([
      [room.id, first.id, 'like'],
      [room.id, first.id, 'like'],
    ]);
    expect(container.textContent).toContain('Вы проголосовали');
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it.each([false, true])(
  'waits for the write pause before verifying a lost game swipe (left: %s)',
  async (left) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const room: Room = { ...initialRoom, status: 'voting', deck: [first], total: 1 };
    const write = vi
      .spyOn(gameRooms, 'vote')
      .mockRejectedValue(new ApiError(503, 'Пауза 5 секунд.', 5_000));
    const read = vi
      .spyOn(gameRooms, 'get')
      .mockResolvedValue({ room: { ...room, revision: 2, deck: [], done: 1 } });
    vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
    const container = document.createElement('div');
    const root = createRoot(container);
    const retry = () =>
      [...container.querySelectorAll('button')].find(
        ({ textContent }) => textContent?.trim() === 'Повторить тот же голос',
      );
    try {
      await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
      await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
      expect(retry()).toBeDefined();
      await act(async () => retry()?.click());
      await act(async () => vi.advanceTimersByTimeAsync(4_999));
      expect(read).not.toHaveBeenCalled();
      expect(write).toHaveBeenCalledOnce();
      if (left) await act(async () => root.render(null));
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(read).toHaveBeenCalledTimes(left ? 0 : 1);
      expect(write).toHaveBeenCalledOnce();
      expect(retry()).toBeUndefined();
      if (!left) expect(container.textContent).toContain('Вы проголосовали');
      expect(container.querySelector('[role="alert"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it('resumes checking a lost vote after reopening during the server pause', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const room: Room = { ...initialRoom, status: 'voting', deck: [first], total: 1 };
  const write = vi
    .spyOn(gameRooms, 'vote')
    .mockRejectedValue(new ApiError(503, 'Пауза 5 секунд.', 5_000));
  const read = vi
    .spyOn(gameRooms, 'get')
    .mockResolvedValue({ room: { ...room, revision: 2, deck: [], done: 1 } });
  vi.spyOn(gameRooms, 'connect').mockImplementation(() => ({ close: vi.fn() }) as unknown as WebSocket);
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (visit?: number) =>
    root.render(
      <VoteStoreProvider>
        {visit !== undefined && (
          <RoomPage key={visit} initial={{ room }} user={owner} goHome={vi.fn()} />
        )}
      </VoteStoreProvider>,
    );
  try {
    await act(async () => render(1));
    await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
    await act(async () => render());
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    await act(async () => render(2));
    expect(container.textContent).toContain('Повторить тот же голос');
    await act(async () => vi.advanceTimersByTimeAsync(2_999));
    expect(read).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(read).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('Вы проголосовали');
    expect(container.textContent).not.toContain('Повторить тот же голос');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each(['committed', 'missing', 'committed before retry'] as const)(
  'reconciles an unconfirmed game swipe before sending another write (%s)',
  async (outcome) => {
    const voting: Room = {
      ...initialRoom,
      id: 'uncertain-' + outcome,
      status: 'voting',
      deck: [first],
      total: 1,
    };
    const accepted = { ...voting, revision: 2, deck: [], done: 1, superlike_used: true };
    const check = deferred<void>();
    vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
    const read = vi
      .spyOn(gameRooms, 'get')
      .mockImplementationOnce(async () => {
        await check.promise;
        return { room: outcome === 'committed' ? accepted : voting };
      })
      .mockResolvedValue({ room: outcome === 'committed before retry' ? accepted : voting });
    const write = vi
      .spyOn(gameRooms, 'vote')
      .mockRejectedValueOnce(new TypeError('Ответ потерян.'))
      .mockResolvedValue({ room: accepted });
    const container = document.createElement('div');
    const root = createRoot(container);
    const button = (label: string) =>
      [...container.querySelectorAll('button')].find(({ textContent }) => textContent?.trim() === label);
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: voting }} user={owner} goHome={vi.fn()} />),
      );
      await act(async () => button('Суперлайк')?.click());
      expect(read).toHaveBeenCalledOnce();
      expect(button('Пропуск')?.getAttribute('aria-disabled')).toBe('true');
      expect(button('Повторить тот же голос')?.getAttribute('aria-disabled')).toBe('true');
      await act(async () => check.resolve());
      if (outcome !== 'committed') {
        await act(async () => button('Пропуск')?.click());
        expect(write).toHaveBeenCalledOnce();
        await act(async () => button('Повторить тот же голос')?.click());
        expect(read).toHaveBeenCalledTimes(2);
      }
      const expectedVote = [voting.id, first.id, 'superlike'];
      expect(write.mock.calls).toEqual(
        outcome === 'missing' ? [expectedVote, expectedVote] : [expectedVote],
      );
      expect(button('Пропуск')).toBeUndefined();
      expect(container.textContent).toContain('Вы проголосовали');
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);
