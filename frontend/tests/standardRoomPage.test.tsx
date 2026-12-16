import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, setAccessToken } from '../src/api';
import StandardRoomPage from '../src/StandardRoomPage';
import { createStandardRoomChanges } from '../src/standardRoomChanges';
import { standardRooms, type StandardRoom, type StandardVote } from '../src/standardRooms';
import { VoteStoreProvider } from '../src/usePendingVote';
import type { Card } from '../src/types';
import { deferred } from './deferred';

const room: StandardRoom = {
  id: 'room',
  owner_id: 'owner',
  title: 'Вечер',
  status: 'open',
  invite_code: 'ABC23456',
  created_at: '2026-12-01T22:00:00Z',
};
const card: Card = {
  id: 'option',
  title: 'Вариант',
  description: '',
  kind: null,
  image: null,
  tags: [],
  meta: '',
};
const user = { id: 'owner', name: 'Организатор', username: 'owner', avatar: null };

beforeEach(() => setAccessToken(''));

it('keeps the write pause when a room is reopened after a rate-limited close', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const changes = createStandardRoomChanges();
  vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: room });
  vi.spyOn(standardRooms, 'options').mockResolvedValue([]);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
  vi.spyOn(standardRooms, 'winner').mockResolvedValue(null);
  const close = vi
    .spyOn(standardRooms, 'close')
    .mockRejectedValueOnce(new ApiError(429, 'Пауза 30 секунд.', 30_000))
    .mockResolvedValue({ ...room, status: 'closed' });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  function show(visit: number) {
    root.render(
      <StandardRoomPage
        key={visit}
        initial={{ data: room }}
        changes={changes}
        user={user}
        goHome={vi.fn()}
      />,
    );
  }
  const finish = () =>
    [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find(({ textContent }) => textContent?.trim() === 'Завершить голосование')
      ?.click();
  try {
    await act(async () => show(1));
    await act(async () => finish());
    expect(close).toHaveBeenCalledOnce();
    await act(async () => show(2));
    await act(async () => finish());
    expect(close).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    await act(async () => finish());
    expect(close).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.result-panel')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each([true, false])(
  'keeps the newest confirmed title when an earlier write finishes late (second save: %s)',
  async (saved) => {
    const opened = { ...room, id: 'rename-order-' + saved };
    const older = { ...opened, title: 'Первое название' };
    const latest = { ...opened, title: 'Второе название' };
    const changes = createStandardRoomChanges();
    const response = deferred<StandardRoom>();
    vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: opened });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
    const write = vi
      .spyOn(standardRooms, 'update')
      .mockReturnValueOnce(response.promise)
      .mockImplementationOnce(async () => {
        if (!saved) throw new ApiError(422, 'Название отклонено.');
        return latest;
      });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const render = (visit: number) =>
      root.render(
        <StandardRoomPage
          key={visit}
          initial={{ data: opened }}
          changes={changes}
          user={user}
          goHome={vi.fn()}
        />,
      );
    async function save(title: string) {
      await act(async () =>
        [...container.querySelectorAll('button')]
          .find((button) => button.textContent?.trim() === 'Настройки')
          ?.click(),
      );
      const field = container.querySelector<HTMLInputElement>('dialog input')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, title);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => container.querySelector<HTMLFormElement>('dialog form')?.requestSubmit());
    }
    try {
      await act(async () => render(1));
      await save(older.title);
      await act(async () => render(2));
      await save(latest.title);
      expect(container.querySelector('h1')?.textContent).toBe(saved ? latest.title : opened.title);
      await act(async () => response.resolve(older));
      const expected = saved ? latest.title : older.title;
      expect(container.querySelector('h1')?.textContent).toBe(expected);
      expect(changes.displayTitle(opened.id, opened.title, 'list')).toBe(expected);
      expect(write.mock.calls).toEqual([
        [opened.id, older.title],
        [opened.id, latest.title],
      ]);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.restoreAllMocks();
    }
  },
);

it.each([true, false])(
  'checks the saved title after losing the settings response (saved: %s)',
  async (saved) => {
    const opened = { ...room, id: 'rename-response-' + saved };
    const title = 'Планы на пятницу';
    const serverRoom = { ...opened, title: saved ? title : opened.title };
    const read = vi
      .spyOn(standardRooms, 'readBoardRoom')
      .mockResolvedValueOnce({ data: opened })
      .mockResolvedValue({ data: serverRoom });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
    const write = vi
      .spyOn(standardRooms, 'update')
      .mockRejectedValue(new ApiError(503, 'Ответ о сохранении потерян.'));
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<StandardRoomPage initial={{ data: opened }} user={user} goHome={vi.fn()} />),
      );
      await act(async () =>
        [...container.querySelectorAll('button')]
          .find((button) => button.textContent?.trim() === 'Настройки')
          ?.click(),
      );
      const field = container.querySelector<HTMLInputElement>('dialog input')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, title);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => container.querySelector<HTMLFormElement>('dialog form')?.requestSubmit());
      expect(write).toHaveBeenCalledExactlyOnceWith(opened.id, title);
      expect(read).toHaveBeenNthCalledWith(2, opened.id, expect.any(AbortSignal), undefined);
      expect(container.querySelector('h1')?.textContent).toBe(serverRoom.title);
      if (saved) {
        expect(container.querySelector('dialog')).toBeNull();
        expect(container.querySelector('[role="alert"]')).toBeNull();
      } else {
        expect(field.value).toBe(title);
        expect(container.querySelector('dialog [role="alert"]')?.textContent).toBe(
          'Ответ о сохранении потерян.',
        );
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.restoreAllMocks();
    }
  },
);

it.each([false, true])(
  'announces standard results and preserves focus outside the panel (%s)',
  async (moveFocus) => {
    const opened = { ...room, id: 'result-focus-' + moveFocus };
    const closed = { ...opened, status: 'closed' as const };
    const winner = deferred<Card>();
    vi.spyOn(standardRooms, 'readBoardRoom')
      .mockResolvedValueOnce({ data: opened })
      .mockResolvedValue({ data: closed });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
    vi.spyOn(standardRooms, 'close').mockResolvedValue(closed);
    vi.spyOn(standardRooms, 'winner').mockReturnValue(winner.promise);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <>
            <button id="outside">Другой раздел</button>
            <StandardRoomPage initial={{ data: opened }} user={user} goHome={vi.fn()} />
          </>,
        ),
      );
      const outside = container.querySelector<HTMLButtonElement>('#outside')!;
      const close = container.querySelector<HTMLButtonElement>('.start-area button')!;
      close.focus();
      await act(async () => close.click());
      if (moveFocus) outside.focus();
      await act(async () => winner.resolve(card));
      const heading = container.querySelector('.result-panel h2');
      expect(heading?.textContent).toBe('Есть победитель!');
      expect(document.activeElement).toBe(moveFocus ? outside : heading);
      const winnerTitle = heading?.getAttribute('aria-describedby');
      expect(winnerTitle && document.getElementById(winnerTitle)?.textContent).toBe(card.title);
      expect(container.querySelector('.visually-hidden[role="status"]')?.textContent).toBe(
        moveFocus ? `Есть победитель! ${card.title}` : '',
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.restoreAllMocks();
    }
  },
);

it('loads the result on a manual refresh before requesting cards from a closed room', async () => {
  const opened = { ...room, id: 'closed-before-refresh' };
  const closed = { ...opened, status: 'closed' as const };
  const stuck = deferred<Card[]>();
  vi.spyOn(standardRooms, 'readBoardRoom')
    .mockResolvedValueOnce({ data: opened })
    .mockResolvedValue({ data: closed });
  const options = vi
    .spyOn(standardRooms, 'options')
    .mockResolvedValueOnce([card])
    .mockReturnValue(stuck.promise);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
  const winner = vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<StandardRoomPage initial={{ data: opened }} user={user} goHome={vi.fn()} />),
    );
    expect(container.querySelector('.swipe-card')).not.toBeNull();
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent?.trim() === 'Обновить')
        ?.click(),
    );
    expect(container.textContent).toContain('Есть победитель!');
    expect(container.querySelector('.swipe-card')).toBeNull();
    expect(winner).toHaveBeenCalledExactlyOnceWith(opened.id, expect.any(AbortSignal), undefined);
    expect(options).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it('updates the room title even when refreshing the deck fails', async () => {
  const opened = { ...room, id: 'title-with-deck-error' };
  const renamed = { ...opened, title: 'Пятничный кинопоказ' };
  vi.spyOn(standardRooms, 'readBoardRoom')
    .mockResolvedValueOnce({ data: opened })
    .mockResolvedValue({ data: renamed });
  vi.spyOn(standardRooms, 'options')
    .mockResolvedValueOnce([card])
    .mockRejectedValueOnce(new ApiError(503, 'Колода временно недоступна.'));
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<StandardRoomPage initial={{ data: opened }} user={user} goHome={vi.fn()} />),
    );
    expect(container.querySelector('h1')?.textContent).toBe(opened.title);
    await act(async () =>
      [...container.querySelectorAll('button')]
        .find((button) => button.textContent?.trim() === 'Обновить')
        ?.click(),
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Колода временно недоступна.');
    expect(container.querySelector('h1')?.textContent).toBe(renamed.title);
    expect(container.querySelector('.swipe-card h3')?.textContent).toBe(card.title);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it('holds manual refresh and keeps the previous deck until Retry-After passes', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const opened = { ...room, id: 'board-rate-limited' };
  const read = vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: opened });
  const options = vi
    .spyOn(standardRooms, 'options')
    .mockResolvedValueOnce([card])
    .mockRejectedValueOnce(new ApiError(429, 'Пауза 30 секунд.', 30_000))
    .mockResolvedValue([card]);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
  const container = document.createElement('div');
  const root = createRoot(container);
  const refresh = () => container.querySelector<HTMLButtonElement>('.lobby-actions button')?.click();
  try {
    await act(async () =>
      root.render(<StandardRoomPage initial={{ data: opened }} user={user} goHome={vi.fn()} />),
    );
    await act(async () => refresh());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Пауза 30 секунд.');
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => refresh());
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(read).toHaveBeenCalledTimes(2);
    expect(options).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.swipe-card h3')?.textContent).toBe(card.title);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(read).toHaveBeenCalledTimes(4);
    expect(options).toHaveBeenCalledTimes(3);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('updates the currently mounted room when an earlier screen publishes confirmed changes', async () => {
  const entered = { ...room, id: 'late-room-changes' };
  const changes = createStandardRoomChanges();
  const read = vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: entered });
  vi.spyOn(standardRooms, 'options').mockResolvedValue([]);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
  const pendingWrite = deferred<void>();
  const newTitle = 'Новое название';
  const publish = pendingWrite.promise.then(() => {
    changes.rememberOption(entered.id, card);
    changes.beginTitleWrite(entered)({ ...entered, title: newTitle });
  });
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (view: string) =>
    root.render(
      <StandardRoomPage
        key={view}
        initial={{ data: entered }}
        changes={changes}
        user={user}
        goHome={vi.fn()}
      />,
    );
  try {
    await act(async () => render('first entry'));
    await act(async () => render('second entry'));
    expect(container.querySelector('.swipe-card')).toBeNull();
    expect(container.querySelector('h1')?.textContent).toBe(entered.title);
    expect(read).toHaveBeenCalledTimes(2);

    await act(async () => {
      pendingWrite.resolve();
      await publish;
    });
    expect(container.querySelector('.swipe-card h3')?.textContent).toBe(card.title);
    expect(container.querySelector('h1')?.textContent).toBe(newTitle);
    expect(read).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it.each(['close', 'rejected vote'] as const)(
  'loads results in a reopened room when the earlier screen confirms closure through %s',
  async (source) => {
    const entered = { ...room, id: 'late-close-' + source };
    const changes = createStandardRoomChanges();
    const response = deferred<void>();
    vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: entered });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
    const winner = vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
    const write =
      source === 'close'
        ? vi.spyOn(standardRooms, 'close').mockImplementation(async () => {
            await response.promise;
            return { ...entered, status: 'closed' };
          })
        : vi.spyOn(standardRooms, 'vote').mockImplementation(async () => {
            await response.promise;
            throw new ApiError(400, 'Комната закрыта, или срок голосование истёк');
          });
    const container = document.createElement('div');
    const root = createRoot(container);
    const render = (screen: string) =>
      root.render(
        <StandardRoomPage
          key={screen}
          changes={changes}
          initial={{ data: entered }}
          user={user}
          goHome={vi.fn()}
        />,
      );
    try {
      await act(async () => render('первый экран'));
      const button =
        source === 'close'
          ? [...container.querySelectorAll('button')].find(
              ({ textContent }) => textContent?.trim() === 'Завершить голосование',
            )
          : container.querySelector<HTMLButtonElement>('.vote-button.like');
      await act(async () => button?.click());
      expect(write).toHaveBeenCalledOnce();
      await act(async () => render('после повторного входа'));
      expect(container.querySelector('.swipe-card')).not.toBeNull();
      await act(async () => response.resolve());
      expect(winner).toHaveBeenCalledOnce();
      expect(container.querySelector('.result-panel h2')?.textContent).toBe('Есть победитель!');
      expect(container.querySelector('.winner-card h3')?.textContent).toBe(card.title);
      expect(container.querySelector('.vote-button')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it.each([503, 429])('retries result error %s without reloading the closed room', async (status) => {
  vi.useFakeTimers();
  const closed = { ...room, id: 'closed-results-retry', status: 'closed' as const };
  const read = vi.spyOn(standardRooms, 'readBoardRoom');
  const winner = vi
    .spyOn(standardRooms, 'winner')
    .mockRejectedValueOnce(
      new ApiError(
        status,
        'Временный сбой итогов.',
        status === 429 ? performance.now() + 30_000 : undefined,
      ),
    )
    .mockResolvedValueOnce(card);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<StandardRoomPage initial={{ data: closed }} user={user} goHome={vi.fn()} />),
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Временный сбой итогов.');
    if (status === 429) {
      await act(async () => vi.advanceTimersByTimeAsync(29_000));
      expect(winner).toHaveBeenCalledOnce();
    }
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(container.textContent).toContain('Есть победитель!');
    expect(winner).toHaveBeenCalledTimes(2);
    expect(read).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('waits for Retry-After even when the status read after closure supplies a new clock', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const opened = { ...room, id: 'closed-results-clock' };
  const closed = { ...opened, status: 'closed' as const };
  const firstClock = { time: Date.parse(room.created_at), receivedAt: 0 };
  const latestClock = { time: firstClock.time + 1_000, receivedAt: 1_000 };
  const roomStatus = deferred<{ data: StandardRoom; clock: typeof firstClock }>();
  vi.spyOn(standardRooms, 'readBoardRoom')
    .mockResolvedValueOnce({ data: opened, clock: firstClock })
    .mockReturnValueOnce(roomStatus.promise);
  vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map([[card.id, 'like']]));
  vi.spyOn(standardRooms, 'close').mockResolvedValue(closed);
  const winner = vi
    .spyOn(standardRooms, 'winner')
    .mockRejectedValueOnce(new ApiError(429, 'Пауза 30 секунд.', 30_000))
    .mockResolvedValueOnce(card);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <StandardRoomPage initial={{ data: opened, clock: firstClock }} user={user} goHome={vi.fn()} />,
      ),
    );
    await act(async () =>
      [...container.querySelectorAll('button')]
        .find((button) => button.textContent?.includes('Завершить голосование'))
        ?.click(),
    );
    expect(winner).toHaveBeenCalledExactlyOnceWith(opened.id, expect.any(AbortSignal), firstClock);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Пауза 30 секунд.');

    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    await act(async () => roomStatus.resolve({ data: closed, clock: latestClock }));
    await act(async () => vi.advanceTimersByTimeAsync(28_999));
    expect(winner).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(winner).toHaveBeenNthCalledWith(2, opened.id, expect.any(AbortSignal), latestClock);
    expect(container.textContent).toContain('Есть победитель!');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each([false, true])(
  'blocks a vote retry after the deadline, including during /me (%s)',
  async (inFlight) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const time = Date.parse(room.created_at);
    const timed = { ...room, deadline: new Date(time + 5_000).toISOString() };
    const clock = { time, receivedAt: performance.now() };
    const check = deferred<Map<string, StandardVote>>();
    vi.spyOn(standardRooms, 'readBoardRoom')
      .mockResolvedValueOnce({ data: timed, clock })
      .mockResolvedValueOnce({ data: timed })
      .mockRejectedValue(new ApiError(503, 'Сбой проверки срока.'));
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    vi.spyOn(standardRooms, 'votes')
      .mockResolvedValueOnce(new Map())
      .mockResolvedValueOnce(new Map())
      .mockReturnValueOnce(check.promise);
    const vote = vi.spyOn(standardRooms, 'vote').mockRejectedValue(new TypeError('Ответ потерян.'));
    const container = document.createElement('div');
    const root = createRoot(container);
    const retry = () =>
      [...container.querySelectorAll('button')].find(
        ({ textContent }) => textContent?.trim() === 'Повторить тот же голос',
      );
    try {
      await act(async () =>
        root.render(<StandardRoomPage initial={{ data: timed, clock }} user={user} goHome={vi.fn()} />),
      );
      await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
      const button = retry()!;
      expect(button.getAttribute('aria-disabled')).toBe('false');
      if (inFlight) await act(async () => button.click());
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      expect(container.querySelector('.room-subtitle .badge')?.textContent).toBe('Завершена');
      expect(container.querySelector('[role="alert"]')?.textContent).toBe('Сбой проверки срока.');
      if (inFlight) await act(async () => check.resolve(new Map()));
      expect(retry()).toBeUndefined();
      expect(vote).toHaveBeenCalledExactlyOnceWith(room.id, card.id, 'like');
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it.each(['missing Date', '503'] as const)(
  'still loads results at the deadline after %s',
  async (fault) => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    const time = Date.parse(room.created_at);
    const timed = { ...room, deadline: new Date(time + 5_000).toISOString() };
    const clock = { time, receivedAt: performance.now() };
    const read = vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValueOnce({ data: timed, clock });
    if (fault === '503') read.mockRejectedValueOnce(new ApiError(503, 'Временный сбой.'));
    else read.mockResolvedValueOnce({ data: timed });
    read.mockResolvedValue({ data: timed });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map<string, StandardVote>());
    const results = vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<StandardRoomPage initial={{ data: timed, clock }} user={user} goHome={vi.fn()} />),
      );
      if (fault === 'missing Date') {
        await act(async () =>
          container.querySelector<HTMLButtonElement>('.lobby-actions button')?.click(),
        );
        // Ручное обновление сверяет статус до и после чтения колоды открытой комнаты.
        expect(read).toHaveBeenCalledTimes(3);
      }
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      if (fault === '503') {
        expect(results).not.toHaveBeenCalled();
        await act(async () => vi.advanceTimersByTimeAsync(1_000));
      }
      expect(read).toHaveBeenCalledTimes(fault === 'missing Date' ? 4 : 3);
      expect(results).toHaveBeenCalledOnce();
      expect(container.textContent).toContain('Есть победитель!');
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it.each(['status', 'results'] as const)(
  'recovers the %s automatically when the outage outlasts the quick retries',
  async (failingRead) => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    const time = Date.parse(room.created_at);
    vi.setSystemTime(time);
    const timed = { ...room, deadline: new Date(time + 5_000).toISOString() };
    const snapshot = () => ({ data: timed, clock: { time: Date.now(), receivedAt: performance.now() } });
    const read = vi.spyOn(standardRooms, 'readBoardRoom').mockImplementation(async () => snapshot());
    const winner = vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
    const container = document.createElement('div');
    const root = createRoot(container);
    const retry = failingRead === 'status' ? read : winner;
    const initialCalls = failingRead === 'status' ? 1 : 0;
    try {
      await act(async () =>
        root.render(<StandardRoomPage initial={snapshot()} user={user} goHome={vi.fn()} />),
      );
      retry.mockRejectedValue(new ApiError(503, 'Временный сбой.'));
      for (const delay of [5_000, 1_000, 2_000, 4_000]) {
        await act(async () => vi.advanceTimersByTimeAsync(delay));
      }
      expect(retry).toHaveBeenCalledTimes(initialCalls + 4);
      expect(container.textContent).not.toContain('Есть победитель!');

      read.mockImplementation(async () => snapshot());
      winner.mockResolvedValue(card);
      await act(async () => vi.advanceTimersByTimeAsync(29_999));
      expect(retry).toHaveBeenCalledTimes(initialCalls + 4);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(retry).toHaveBeenCalledTimes(initialCalls + 5);
      expect(container.textContent).toContain('Есть победитель!');
      await act(async () => vi.advanceTimersByTimeAsync(90_000));
      expect(retry).toHaveBeenCalledTimes(initialCalls + 5);
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it('checks the deadline even when the opening deck read failed', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const time = Date.parse(room.created_at);
  vi.setSystemTime(time);
  const timed = { ...room, deadline: new Date(time + 5_000).toISOString() };
  const clock = { time, receivedAt: performance.now() };
  const read = vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: timed });
  const options = vi
    .spyOn(standardRooms, 'options')
    .mockRejectedValue(new ApiError(503, 'Колода временно недоступна.'));
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map<string, StandardVote>());
  const winner = vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<StandardRoomPage initial={{ data: timed, clock }} user={user} goHome={vi.fn()} />),
    );
    expect(container.textContent).toContain('Колода временно недоступна.');
    expect(read).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(winner).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledTimes(2);
    expect(options).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('Есть победитель!');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('confirms closure after the cards Retry-After without reading the deck again', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const time = Date.parse(room.created_at);
  vi.setSystemTime(time);
  const timed = { ...room, deadline: new Date(time + 5_000).toISOString() };
  const read = vi
    .spyOn(standardRooms, 'readBoardRoom')
    .mockResolvedValueOnce({ data: timed })
    .mockResolvedValueOnce({ data: timed })
    .mockResolvedValue({ data: { ...timed, status: 'closed' } });
  const options = vi
    .spyOn(standardRooms, 'options')
    .mockResolvedValueOnce([card])
    .mockImplementationOnce(async () => {
      throw new ApiError(429, 'Пауза 30 секунд.', performance.now() + 30_000);
    })
    .mockResolvedValue([card]);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map<string, StandardVote>());
  const winner = vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<StandardRoomPage initial={{ data: timed }} user={user} goHome={vi.fn()} />),
    );
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(container.textContent).toContain('Пауза 30 секунд.');
    expect(read).toHaveBeenCalledTimes(2);
    expect(options).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(options).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(read).toHaveBeenCalledTimes(3);
    expect(options).toHaveBeenCalledTimes(2);
    expect(winner).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('Есть победитель!');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('honors Retry-After immediately while the second deck request is still in flight', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const time = Date.parse(room.created_at);
  vi.setSystemTime(time);
  const timed = { ...room, deadline: new Date(time + 5_000).toISOString() };
  const votes = deferred<ReadonlyMap<string, StandardVote>>();
  const options = vi
    .spyOn(standardRooms, 'options')
    .mockRejectedValueOnce(new ApiError(429, 'Пауза 30 секунд.', performance.now() + 30_000))
    .mockResolvedValue([card]);
  vi.spyOn(standardRooms, 'votes').mockReturnValueOnce(votes.promise).mockResolvedValue(new Map());
  const read = vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: timed });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<StandardRoomPage initial={{ data: timed }} user={user} goHome={vi.fn()} />),
    );
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(options).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(options).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    votes.resolve(new Map());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('checks server time within thirty seconds when Date was absent and the device clock is slow', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const time = Date.parse(room.created_at);
  vi.setSystemTime(time - 4 * 3_600_000);
  const timed = { ...room, deadline: new Date(time + 5_000).toISOString() };
  const read = vi
    .spyOn(standardRooms, 'readBoardRoom')
    .mockResolvedValueOnce({ data: timed })
    .mockImplementation(async () => ({
      data: timed,
      clock: { time: time + performance.now(), receivedAt: performance.now() },
    }));
  vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
  const winner = vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<StandardRoomPage initial={{ data: timed }} user={user} goHome={vi.fn()} />),
    );
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(read).toHaveBeenCalledOnce();
    expect(winner).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(read).toHaveBeenCalledTimes(2);
    expect(winner).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('Есть победитель!');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each([false, true])(
  'schedules the deadline from the first room read without Date (later clock: %s)',
  async (laterClock) => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    const time = Date.parse(room.created_at);
    vi.setSystemTime(time);
    const timed = { ...room, deadline: new Date(time + 5_000).toISOString() };
    const read = vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValueOnce({ data: timed });
    if (laterClock) {
      read.mockImplementationOnce(async () => ({
        data: timed,
        clock: { time: time + 3_000, receivedAt: performance.now() },
      }));
    } else {
      read.mockResolvedValueOnce({ data: { ...timed, status: 'closed' } });
    }
    read.mockResolvedValue({ data: timed });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map<string, StandardVote>());
    const results = vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<StandardRoomPage initial={{ data: timed }} user={user} goHome={vi.fn()} />),
      );
      await act(async () => vi.advanceTimersByTimeAsync(4_999));
      expect(read).toHaveBeenCalledOnce();
      expect(results).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      if (laterClock) {
        expect(read).toHaveBeenCalledTimes(3);
        expect(results).not.toHaveBeenCalled();
        expect(container.textContent).toContain('Открыта');
        await act(async () => vi.advanceTimersByTimeAsync(2_000));
      } else {
        expect(read).toHaveBeenCalledTimes(2);
      }
      expect(results).toHaveBeenCalledOnce();
      expect(container.textContent).toContain('Есть победитель!');
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it('keeps an estimated deadline provisional until a later room read confirms the end', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const time = Date.parse(room.created_at);
  vi.setSystemTime(time + 4 * 3_600_000);
  const timed = { ...room, deadline: new Date(time + 5_000).toISOString() };
  const read = vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: timed });
  vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map<string, StandardVote>());
  const results = vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
  const container = document.createElement('div');
  const root = createRoot(container);
  const onFinished = vi.fn();
  try {
    await act(async () =>
      root.render(
        <StandardRoomPage
          initial={{ data: timed }}
          user={user}
          goHome={vi.fn()}
          onFinished={onFinished}
        />,
      ),
    );
    expect(container.querySelector('.badge')?.textContent).toBe('Открыта');
    expect(onFinished).not.toHaveBeenCalled();
    expect(results).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(read).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(read).toHaveBeenCalledTimes(3);
    expect(results).not.toHaveBeenCalled();
    read.mockImplementation(async () => ({
      data: timed,
      clock: { time, receivedAt: performance.now() },
    }));
    await act(async () => container.querySelector<HTMLButtonElement>('.lobby-actions button')?.click());
    expect(container.querySelector('.badge')?.textContent).toBe('Открыта');
    expect(container.textContent).not.toContain('Уточняем срок');
    read.mockResolvedValue({ data: timed });
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(onFinished).toHaveBeenCalledExactlyOnceWith(room.id, timed.deadline);
    expect(results).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('Есть победитель!');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each([false, true])(
  'confirms closure after losing its response (first check fails: %s)',
  async (failedCheck) => {
    const check = deferred<void>();
    const read = vi
      .spyOn(standardRooms, 'readBoardRoom')
      .mockResolvedValueOnce({ data: room })
      .mockImplementationOnce(async () => {
        await check.promise;
        if (failedCheck) throw new ApiError(503, 'Сбой проверки.');
        return { data: { ...room, status: 'closed' } };
      })
      .mockResolvedValue({ data: { ...room, status: 'closed' } });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map<string, StandardVote>());
    const close = vi.spyOn(standardRooms, 'close').mockRejectedValue(new TypeError('Ответ потерян.'));
    const results = vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
    const container = document.createElement('div');
    const root = createRoot(container);
    const like = () => container.querySelector<HTMLButtonElement>('.vote-button.like');
    try {
      await act(async () =>
        root.render(<StandardRoomPage initial={{ data: room }} user={user} goHome={vi.fn()} />),
      );
      await act(async () => container.querySelector<HTMLButtonElement>('.start-area button')?.click());
      expect(close).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledTimes(2);
      expect(like()?.getAttribute('aria-disabled')).toBe('true');
      await act(async () => check.resolve());
      if (failedCheck) {
        expect(like()?.getAttribute('aria-disabled')).toBe('true');
        expect(results).not.toHaveBeenCalled();
        await act(async () =>
          container.querySelector<HTMLButtonElement>('.lobby-actions button')?.click(),
        );
      }
      expect(like()).toBeNull();
      expect(results).toHaveBeenCalledOnce();
      expect(container.textContent).toContain('Есть победитель!');
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it.each(['pending on reentry', 'failed before reentry', 'room still open'] as const)(
  'keeps one close operation and verifies its uncertain outcome across screens (%s)',
  async (scenario) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const entered = { ...room, id: 'reentered-after-lost-close-' + scenario };
    const changes = createStandardRoomChanges();
    const response = deferred<void>();
    const check = deferred<void>();
    let writingFailed = false;
    const read = vi.spyOn(standardRooms, 'readBoardRoom').mockImplementation(async () => {
      if (!writingFailed) return { data: entered };
      await check.promise;
      return { data: { ...entered, status: scenario === 'room still open' ? 'open' : 'closed' } };
    });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
    const winner = vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
    const write = vi.spyOn(standardRooms, 'close').mockImplementation(async () => {
      await response.promise;
      throw new ApiError(503, 'Ответ о закрытии потерян.', 10_000);
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    const render = (screen: string | null) =>
      root.render(
        screen && (
          <StandardRoomPage
            key={screen}
            changes={changes}
            initial={{ data: entered }}
            user={user}
            goHome={vi.fn()}
          />
        ),
      );
    const close = () => container.querySelector<HTMLButtonElement>('.start-area button');
    const vote = () => container.querySelector<HTMLButtonElement>('.vote-button.like');
    try {
      await act(async () => render('первый'));
      await act(async () => close()?.click());
      expect(write).toHaveBeenCalledOnce();
      if (scenario === 'failed before reentry') {
        await act(async () => render(null));
      } else {
        await act(async () => render('второй'));
        expect(close()?.disabled).toBe(true);
        expect(vote()?.getAttribute('aria-disabled')).toBe('true');
        await act(async () => close()?.click());
        expect(write).toHaveBeenCalledOnce();
      }
      const readBeforeFailure = read.mock.calls.length;
      await act(async () => {
        writingFailed = true;
        response.resolve();
      });
      if (scenario === 'failed before reentry') await act(async () => render('второй'));
      expect(close()).toBeNull();
      expect(container.textContent).toContain('Проверяем, завершилось ли голосование…');
      await act(async () => vi.advanceTimersByTimeAsync(9_999));
      expect(read).toHaveBeenCalledTimes(readBeforeFailure);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(read).toHaveBeenCalledTimes(readBeforeFailure + 1);
      await act(async () => check.resolve());
      expect(write).toHaveBeenCalledOnce();
      if (scenario === 'room still open') {
        expect(close()?.disabled).toBe(false);
        expect(vote()?.getAttribute('aria-disabled')).toBe('false');
        expect(winner).not.toHaveBeenCalled();
      } else {
        expect(container.textContent).toContain('Есть победитель!');
        expect(vote()).toBeNull();
        expect(winner).toHaveBeenCalledOnce();
      }
    } finally {
      await act(async () => root.unmount());
      response.resolve();
      check.resolve();
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it('keeps the option dialog error when a previous vote is verified', async () => {
  const entered = { ...room, id: 'concurrent-option' };
  const verification = deferred<Map<string, StandardVote>>();
  vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: entered });
  vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
  vi.spyOn(standardRooms, 'votes')
    .mockResolvedValueOnce(new Map())
    .mockReturnValue(verification.promise);
  vi.spyOn(standardRooms, 'vote').mockRejectedValue(new TypeError('Ответ потерян.'));
  vi.spyOn(standardRooms, 'addOption').mockRejectedValue(new ApiError(422, 'Вариант отклонён.'));
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<StandardRoomPage initial={{ data: entered }} user={user} goHome={vi.fn()} />),
    );
    await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
    const add = [...container.querySelectorAll('button')].find(
      ({ textContent }) => textContent?.trim() === 'Добавить',
    );
    await act(async () => add?.click());
    const input = container.querySelector<HTMLInputElement>('dialog input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'Фильм');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => container.querySelector<HTMLFormElement>('dialog form')?.requestSubmit());
    expect(container.querySelector('dialog [role="alert"]')?.textContent).toBe('Вариант отклонён.');
    await act(async () => verification.resolve(new Map([[card.id, 'like']])));
    expect(container.querySelector('.vote-button.like')).toBeNull();
    expect(container.querySelector('dialog [role="alert"]')?.textContent).toBe('Вариант отклонён.');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  }
});

it.each([false, true])(
  'keeps a confirmed card out of a stale deck without blocking the next vote (left room: %s)',
  async (leftRoom) => {
    vi.useFakeTimers();
    const entered = { ...room, id: `confirmed-vote-${leftRoom}` };
    const next = { ...card, id: 'next', title: 'Следующий вариант' };
    const receipt = deferred<{ option_id: string; vote: 'like' }>();
    vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: entered });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card, next]);
    const votes = vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
    const write = vi
      .spyOn(standardRooms, 'vote')
      .mockReturnValueOnce(receipt.promise)
      .mockImplementationOnce(async (_id, option_id, vote) => ({
        option_id,
        vote: vote === 'pass' ? 'dislike' : 'like',
      }));
    const container = document.createElement('div');
    const root = createRoot(container);
    const render = (open: boolean) =>
      root.render(
        <VoteStoreProvider>
          {open && <StandardRoomPage initial={{ data: entered }} user={user} goHome={vi.fn()} />}
        </VoteStoreProvider>,
      );
    try {
      await act(async () => render(true));
      await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
      if (leftRoom) await act(async () => render(false));
      await act(async () => receipt.resolve({ option_id: card.id, vote: 'like' }));
      if (leftRoom) await act(async () => render(true));
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(votes).toHaveBeenCalledTimes(2);
      expect(container.querySelector('.swipe-card')?.textContent).toContain(next.title);
      expect(container.querySelector('.vote-button.pass')?.getAttribute('aria-disabled')).toBe('false');

      const refresh = () =>
        container.querySelector<HTMLButtonElement>('.room-heading .lobby-actions button')?.click();
      votes.mockResolvedValueOnce(new Map([[card.id, 'like']]));
      await act(async () => refresh());
      expect(container.querySelector('.swipe-card')?.textContent).toContain(next.title);
      await act(async () => refresh());
      expect(votes).toHaveBeenCalledTimes(4);
      expect(container.querySelector('.swipe-card')?.textContent).toContain(next.title);

      votes.mockResolvedValue(
        new Map<string, StandardVote>([
          [card.id, 'like'],
          [next.id, 'pass'],
        ]),
      );
      await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.pass')?.click());
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(write.mock.calls).toEqual([
        [entered.id, card.id, 'like'],
        [entered.id, next.id, 'pass'],
      ]);
      expect(container.textContent).toContain('Вы проголосовали');
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it.each(['committed', 'missing', 'check failed'] as const)(
  'checks a lost vote response before allowing another write (%s)',
  async (outcome) => {
    const verify = deferred<void>();
    const entered = { ...room, id: 'vote-' + outcome };
    vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: entered });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    const votes = vi
      .spyOn(standardRooms, 'votes')
      .mockResolvedValueOnce(new Map())
      .mockImplementationOnce(async () => {
        await verify.promise;
        if (outcome === 'check failed') throw new ApiError(503, 'Сбой проверки голоса.');
        return new Map(outcome === 'committed' ? [[card.id, 'like']] : []);
      })
      .mockResolvedValueOnce(new Map())
      .mockResolvedValue(new Map([[card.id, 'like']]));
    const write = vi
      .spyOn(standardRooms, 'vote')
      .mockRejectedValueOnce(new TypeError('Ответ потерян.'))
      .mockResolvedValue({ option_id: card.id, vote: 'like' });
    const container = document.createElement('div');
    const root = createRoot(container);
    const pass = () => container.querySelector<HTMLButtonElement>('.vote-button.pass');
    const repeatVote = () =>
      [...container.querySelectorAll('button')].find(
        ({ textContent }) => textContent?.trim() === 'Повторить тот же голос',
      );

    try {
      await act(async () =>
        root.render(<StandardRoomPage initial={{ data: entered }} user={user} goHome={vi.fn()} />),
      );
      await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
      expect(votes).toHaveBeenCalledTimes(2);
      expect(pass()?.getAttribute('aria-disabled')).toBe('true');
      expect(repeatVote()?.getAttribute('aria-disabled')).toBe('true');

      await act(async () => verify.resolve());
      if (outcome === 'committed') {
        expect(pass()).toBeNull();
        expect(repeatVote()).toBeUndefined();
        expect(container.querySelector('[role="alert"]')).toBeNull();
        expect(write).toHaveBeenCalledOnce();
        return;
      }

      expect(pass()?.getAttribute('aria-disabled')).toBe('true');
      await act(async () => pass()?.click());
      expect(write).toHaveBeenCalledOnce();
      await act(async () => repeatVote()?.click());
      expect(votes.mock.invocationCallOrder[2]).toBeLessThan(write.mock.invocationCallOrder[1]);
      expect(write.mock.calls).toEqual([
        [entered.id, card.id, 'like'],
        [entered.id, card.id, 'like'],
      ]);
      expect(pass()).toBeNull();
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it('cancels the retry check on exit before a second vote is sent', async () => {
  const entered = { ...room, id: 'exit-during-vote-check' };
  const check = deferred<ReadonlyMap<string, StandardVote>>();
  vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: entered });
  vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
  const votes = vi
    .spyOn(standardRooms, 'votes')
    .mockResolvedValueOnce(new Map())
    .mockResolvedValueOnce(new Map())
    .mockReturnValueOnce(check.promise)
    .mockResolvedValue(new Map());
  const write = vi.spyOn(standardRooms, 'vote').mockRejectedValueOnce(new TypeError('Ответ потерян.'));
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (open: boolean) =>
    root.render(
      <VoteStoreProvider>
        {open && <StandardRoomPage initial={{ data: entered }} user={user} goHome={vi.fn()} />}
      </VoteStoreProvider>,
    );
  const retry = () =>
    [...container.querySelectorAll('button')].find(
      ({ textContent }) => textContent?.trim() === 'Повторить тот же голос',
    );
  try {
    await act(async () => render(true));
    await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
    await act(async () => retry()?.click());
    expect(votes).toHaveBeenCalledTimes(3);
    await act(async () => render(false));
    expect(votes.mock.calls[2][1]?.aborted).toBe(true);
    await act(async () => check.resolve(new Map()));
    expect(write).toHaveBeenCalledExactlyOnceWith(entered.id, card.id, 'like');
    await act(async () => render(true));
    expect(retry()?.getAttribute('aria-disabled')).toBe('false');
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it('honors Retry-After before verifying a lost vote on manual retry', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const entered = { ...room, id: 'rate-limited-vote-check' };
  vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: entered });
  vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
  const votes = vi
    .spyOn(standardRooms, 'votes')
    .mockResolvedValueOnce(new Map())
    .mockRejectedValueOnce(new ApiError(429, 'Пауза 30 секунд.', 30_000))
    .mockResolvedValue(new Map([[card.id, 'like']]));
  const write = vi.spyOn(standardRooms, 'vote').mockRejectedValueOnce(new TypeError('Ответ потерян.'));
  const container = document.createElement('div');
  const root = createRoot(container);
  const retry = () =>
    [...container.querySelectorAll('button')].find(
      ({ textContent }) => textContent?.trim() === 'Повторить тот же голос',
    );
  try {
    await act(async () =>
      root.render(<StandardRoomPage initial={{ data: entered }} user={user} goHome={vi.fn()} />),
    );
    await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Пауза 30 секунд.');
    await act(async () => retry()?.click());
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(votes).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(votes.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(retry()).toBeUndefined();
    expect(write).toHaveBeenCalledExactlyOnceWith(entered.id, card.id, 'like');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each(['vote', 'close'] as const)(
  'waits for the write Retry-After before checking a lost %s',
  async (action) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const entered = { ...room, id: 'paused-write-' + action };
    const submitted = new ApiError(503, 'Сервер запросил паузу.', 20_000);
    const read = vi
      .spyOn(standardRooms, 'readBoardRoom')
      .mockResolvedValueOnce({ data: entered })
      .mockResolvedValue({ data: { ...entered, status: action === 'close' ? 'closed' : 'open' } });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    const votes = vi
      .spyOn(standardRooms, 'votes')
      .mockResolvedValueOnce(new Map())
      .mockResolvedValue(new Map([[card.id, 'like']]));
    const write =
      action === 'vote'
        ? vi.spyOn(standardRooms, 'vote').mockRejectedValue(submitted)
        : vi.spyOn(standardRooms, 'close').mockRejectedValue(submitted);
    const winner = vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
    const container = document.createElement('div');
    const root = createRoot(container);
    const button = () =>
      action === 'vote'
        ? container.querySelector<HTMLButtonElement>('.vote-button.like')
        : [...container.querySelectorAll('button')].find(
            ({ textContent }) => textContent?.trim() === 'Завершить голосование',
          );
    try {
      await act(async () =>
        root.render(<StandardRoomPage initial={{ data: entered }} user={user} goHome={vi.fn()} />),
      );
      await act(async () => button()?.click());
      await act(async () => vi.advanceTimersByTimeAsync(19_999));
      expect(votes).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledOnce();
      expect(winner).not.toHaveBeenCalled();
      expect(container.querySelector('[role="alert"]')?.textContent).toBe('Сервер запросил паузу.');
      await act(async () => vi.advanceTimersByTimeAsync(1));
      if (action === 'vote') {
        expect(votes).toHaveBeenCalledTimes(2);
        expect(container.textContent).toContain('Вы проголосовали');
      } else {
        expect(votes).toHaveBeenCalledOnce();
        expect(winner).toHaveBeenCalledOnce();
        expect(container.textContent).toContain('Есть победитель!');
      }
      expect(write).toHaveBeenCalledOnce();
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it('keeps the write pause when the vote response arrives after reopening the room', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const entered = { ...room, id: 'rate-limited-late-vote' };
  const changes = createStandardRoomChanges();
  const response = deferred<void>();
  vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: entered });
  vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
  const votes = vi
    .spyOn(standardRooms, 'votes')
    .mockResolvedValueOnce(new Map())
    .mockResolvedValueOnce(new Map())
    .mockResolvedValue(new Map([[card.id, 'like']]));
  const write = vi.spyOn(standardRooms, 'vote').mockImplementation(async () => {
    await response.promise;
    throw new ApiError(503, 'Сервер запросил паузу.', 20_000);
  });
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (open: boolean) =>
    root.render(
      <VoteStoreProvider>
        {open && (
          <StandardRoomPage initial={{ data: entered }} user={user} changes={changes} goHome={vi.fn()} />
        )}
      </VoteStoreProvider>,
    );
  try {
    await act(async () => render(true));
    await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
    await act(async () => render(false));
    await act(async () => render(true));
    expect(votes).toHaveBeenCalledTimes(2);
    await act(async () => response.resolve());
    await act(async () => vi.advanceTimersByTimeAsync(19_999));
    expect(votes).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(votes).toHaveBeenCalledTimes(3);
    expect(write).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('Вы проголосовали');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each([true, false])(
  'keeps a conflicting reaction separate from confirmation of the original vote (seen automatically: %s)',
  async (seenAutomatically) => {
    const entered = { ...room, id: `opposite-vote-${seenAutomatically}` };
    vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: entered });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    const different = new Map<string, StandardVote>([[card.id, 'pass']]);
    const recorded = new Map<string, StandardVote>([[card.id, 'like']]);
    const votes = vi
      .spyOn(standardRooms, 'votes')
      .mockResolvedValueOnce(new Map())
      .mockResolvedValueOnce(seenAutomatically ? different : new Map())
      .mockResolvedValueOnce(different)
      .mockResolvedValue(recorded);
    const write = vi
      .spyOn(standardRooms, 'vote')
      .mockRejectedValueOnce(new Error('Ответ потерян.'))
      .mockResolvedValue({ option_id: card.id, vote: 'like' });
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<StandardRoomPage initial={{ data: entered }} user={user} goHome={vi.fn()} />),
      );
      await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
      expect(container.textContent).not.toContain('Вы проголосовали');
      expect(write).toHaveBeenCalledOnce();
      const retry = [...container.querySelectorAll('button')].find(
        ({ textContent }) => textContent?.trim() === 'Повторить тот же голос',
      );
      expect(retry).toBeDefined();
      if (seenAutomatically) expect(container.textContent).toContain('уже сохранён другой выбор');
      await act(async () => retry?.click());
      expect(votes.mock.invocationCallOrder[2]).toBeLessThan(write.mock.invocationCallOrder[1]);
      expect(write.mock.calls).toEqual([
        [entered.id, card.id, 'like'],
        [entered.id, card.id, 'like'],
      ]);
      expect(container.textContent).toContain('Вы проголосовали');
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it.each([true, false])(
  'keeps a pending vote locked across room visits and reconciles it when the response arrives (%s)',
  async (lostResponse) => {
    const entered = { ...room, id: 'reentered-' + lostResponse };
    const response = deferred<void>();
    let recorded = false;
    vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: entered });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    vi.spyOn(standardRooms, 'votes').mockImplementation(
      async () => new Map(recorded ? [[card.id, 'like']] : []),
    );
    const write = vi.spyOn(standardRooms, 'vote').mockImplementation(async () => {
      await response.promise;
      recorded = true;
      if (lostResponse) throw new TypeError('Ответ потерян.');
      return { option_id: card.id, vote: 'like' };
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    const screen = <StandardRoomPage initial={{ data: entered }} user={user} goHome={vi.fn()} />;
    const pass = () => container.querySelector<HTMLButtonElement>('.vote-button.pass');

    try {
      await act(async () => root.render(<VoteStoreProvider>{screen}</VoteStoreProvider>));
      await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
      await act(async () => root.render(<VoteStoreProvider>{null}</VoteStoreProvider>));
      await act(async () => root.render(<VoteStoreProvider>{screen}</VoteStoreProvider>));
      expect(pass()?.getAttribute('aria-disabled')).toBe('true');
      await act(async () => pass()?.click());
      expect(write).toHaveBeenCalledOnce();
      await act(async () => response.resolve());
      expect(pass()).toBeNull();
      expect(container.textContent).toContain('Вы проголосовали');
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it.each(['card', 'room'])(
  'keeps stale controls blocked after a vote receives 404 for the %s',
  async (removed) => {
    const check = deferred<void>();
    const next = { ...card, id: 'next', title: 'Оставшийся вариант' };
    const readRoom = vi
      .spyOn(standardRooms, 'readBoardRoom')
      .mockResolvedValueOnce({ data: room })
      .mockImplementationOnce(async () => {
        await check.promise;
        throw new ApiError(503, 'Сбой проверки комнаты.');
      });
    if (removed === 'room') readRoom.mockRejectedValue(new ApiError(404, 'Комната не найдена.'));
    else readRoom.mockResolvedValue({ data: room });
    vi.spyOn(standardRooms, 'options').mockResolvedValueOnce([card, next]).mockResolvedValue([next]);
    vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map<string, StandardVote>());
    const vote = vi
      .spyOn(standardRooms, 'vote')
      .mockRejectedValue(new ApiError(404, 'Не удалось сохранить голос.'));
    const container = document.createElement('div');
    const root = createRoot(container);
    const like = () => container.querySelector<HTMLButtonElement>('.vote-button.like');

    try {
      await act(async () =>
        root.render(<StandardRoomPage initial={{ data: room }} user={user} goHome={vi.fn()} />),
      );
      expect(container.querySelector('.swipe-card h3')?.textContent).toBe(card.title);
      await act(async () => like()?.click());
      expect(like()?.getAttribute('aria-disabled')).toBe('true');
      expect(container.querySelector('.lobby-panel')).toBeNull();
      await act(async () => check.resolve());
      expect(like()?.getAttribute('aria-disabled')).toBe('true');
      await act(async () => like()?.click());
      expect(vote).toHaveBeenCalledOnce();
      await act(async () =>
        container.querySelector<HTMLButtonElement>('.lobby-actions button')?.click(),
      );

      if (removed === 'room') {
        expect(container.querySelector('h1')?.textContent).toBe('Комната больше недоступна');
        expect(like()).toBeNull();
      } else {
        expect(container.querySelector('.swipe-card h3')?.textContent).toBe(next.title);
        expect(like()?.getAttribute('aria-disabled')).toBe('false');
        expect(container.querySelector('.lobby-panel')).not.toBeNull();
      }
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it.each([403, 404])('hides room actions on %s and keeps them after a transient 503', async (status) => {
  vi.spyOn(standardRooms, 'readBoardRoom')
    .mockResolvedValueOnce({ data: room })
    .mockRejectedValueOnce(new ApiError(503, 'Сервис временно недоступен.'))
    .mockRejectedValueOnce(new ApiError(status, 'Нет доступа к комнате.'));
  vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map<string, StandardVote>());
  const container = document.createElement('div');
  const root = createRoot(container);
  const goHome = vi.fn();

  try {
    await act(async () =>
      root.render(<StandardRoomPage initial={{ data: room }} user={user} goHome={goHome} />),
    );
    const refresh = container.querySelector<HTMLButtonElement>('.lobby-actions button')!;
    await act(async () => refresh.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Сервис временно недоступен.');
    expect(container.querySelector('.vote-button.like')?.getAttribute('aria-disabled')).toBe('false');

    await act(async () => refresh.click());
    expect(container.querySelector('h1')?.textContent).toBe('Комната больше недоступна');
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Нет доступа к комнате.');
    expect(container.querySelector('.vote-button.like')).toBeNull();
    expect(container.querySelector('.lobby-panel')).toBeNull();
    await act(async () => container.querySelector('button')?.click());
    expect(goHome).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it('renders confirmed results after a deadline rejection even when refreshing the room fails', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse(room.created_at));
  const timed = { ...room, id: 'without-date', deadline: '2026-12-01T22:10:00Z' };
  vi.spyOn(standardRooms, 'readBoardRoom')
    .mockResolvedValueOnce({ data: timed })
    .mockRejectedValue(new ApiError(503, 'Состояние комнаты временно недоступно.'));
  vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map<string, StandardVote>());
  vi.spyOn(standardRooms, 'vote').mockRejectedValue(
    new ApiError(400, 'Комната закрыта, или срок голосование истёк'),
  );
  const winner = vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
  const container = document.createElement('div');
  const root = createRoot(container);

  try {
    await act(async () =>
      root.render(<StandardRoomPage initial={{ data: timed }} user={user} goHome={vi.fn()} />),
    );
    expect(winner).not.toHaveBeenCalled();
    await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
    expect(winner).toHaveBeenCalledExactlyOnceWith(timed.id, expect.any(AbortSignal), undefined);
    expect(container.textContent).toContain('Есть победитель!');
    expect(container.querySelector('.vote-button.like')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('removes voting controls as soon as closure is confirmed and retries only the results', async () => {
  const pendingResults = deferred<void>();
  const readRoom = vi
    .spyOn(standardRooms, 'readBoardRoom')
    .mockResolvedValueOnce({ data: room })
    .mockResolvedValueOnce({ data: { ...room, status: 'closed' } });
  vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
  const votes = vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map<string, StandardVote>());
  const winner = vi
    .spyOn(standardRooms, 'winner')
    .mockImplementationOnce(async () => {
      await pendingResults.promise;
      throw new ApiError(503, 'Итоги временно недоступны.');
    })
    .mockResolvedValueOnce(card);
  const container = document.createElement('div');
  const root = createRoot(container);
  const refresh = () => container.querySelector<HTMLButtonElement>('.lobby-actions button')?.click();

  try {
    await act(async () =>
      root.render(<StandardRoomPage initial={{ data: room }} user={user} goHome={vi.fn()} />),
    );
    expect(container.querySelector('.vote-button.like')).not.toBeNull();
    await act(async () => refresh());
    expect(container.querySelector('.room-subtitle .badge')?.textContent).toBe('Завершена');
    expect(container.querySelector('.vote-button.like')).toBeNull();
    expect(container.querySelector('.connection')?.textContent).toBe('Загружаем результаты…');
    await act(async () => pendingResults.resolve());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Итоги временно недоступны.');
    expect(container.querySelector('.vote-button.like')).toBeNull();
    expect(container.querySelector('.start-area')).toBeNull();
    expect(votes).toHaveBeenCalledOnce();
    await act(async () => refresh());
    expect(container.textContent).toContain('Есть победитель!');
    expect(winner).toHaveBeenCalledTimes(2);
    expect(readRoom).toHaveBeenCalledTimes(2);
    expect(votes).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it('does not reopen the screen or label a room active when a read lags behind a successful close', async () => {
  const entered = { ...room, id: 'closed-with-stale-read', deadline: '2099-12-01T22:00:00Z' };
  const read = vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: entered });
  vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
  vi.spyOn(standardRooms, 'close').mockResolvedValue({ ...entered, status: 'closed' });
  vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json([entered]));
  const onFinished = vi.fn();
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <StandardRoomPage
          initial={{ data: entered }}
          user={user}
          goHome={vi.fn()}
          onFinished={onFinished}
        />,
      ),
    );
    await act(async () => container.querySelector<HTMLButtonElement>('.start-area button')?.click());
    expect(read).toHaveBeenCalledTimes(2);
    expect(onFinished).toHaveBeenCalledExactlyOnceWith(entered.id, null);
    expect(container.querySelector('.vote-button.like')).toBeNull();
    expect(container.textContent).toContain('Есть победитель!');
    expect((await standardRooms.list()).rooms).toMatchObject([
      { status: 'finished', finished_at: null },
    ]);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it.each(['open', 'closed'] as const)(
  'checks status %s after a vote rejection with unfamiliar wording',
  async (status) => {
    const readRoom = vi
      .spyOn(standardRooms, 'readBoardRoom')
      .mockResolvedValueOnce({ data: room })
      .mockResolvedValue({ data: { ...room, status } });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map<string, StandardVote>());
    vi.spyOn(standardRooms, 'vote').mockRejectedValue(
      new ApiError(400, 'Голосование сейчас недоступно.'),
    );
    const winner = vi.spyOn(standardRooms, 'winner').mockResolvedValue(card);
    const container = document.createElement('div');
    const root = createRoot(container);
    const like = () => container.querySelector<HTMLButtonElement>('.vote-button.like');

    try {
      await act(async () =>
        root.render(<StandardRoomPage initial={{ data: room }} user={user} goHome={vi.fn()} />),
      );
      await act(async () => like()?.click());
      expect(readRoom).toHaveBeenCalledTimes(status === 'closed' ? 2 : 3);
      if (status === 'closed') {
        expect(like()).toBeNull();
        expect(winner).toHaveBeenCalledOnce();
        expect(container.textContent).toContain('Есть победитель!');
        expect(container.querySelector('[role="alert"]')).toBeNull();
      } else {
        expect(like()).not.toBeNull();
        expect(winner).not.toHaveBeenCalled();
        expect(container.querySelector('[role="alert"]')?.textContent).toBe(
          'Голосование сейчас недоступно.',
        );
      }
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);
