import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ApiError } from '../src/api';
import { History } from '../src/Library';
import StandardRoomPage from '../src/StandardRoomPage';
import { createStandardResultsReader } from '../src/standardResultsReader';
import { standardRooms } from '../src/standardRooms';
import type { Card, RoomSummary } from '../src/types';
import { useHistoryWinners } from '../src/useHistoryWinners';
import { deferred } from './deferred';
import { first, owner } from './gameRoomFixture';

const room: RoomSummary = {
  id: 'history',
  title: 'Встреча',
  mode: null,
  status: 'finished',
  invite_code: 'ABC23456',
  created_at: '2026-12-01T22:00:00Z',
  finished_at: null,
  participant_count: null,
  reason: null,
};

it('only reads missing winners in History and keeps confirmed results across tab switches', async () => {
  const other = { ...room, id: 'empty', title: 'Пустая комната' };
  const game = { ...room, id: 'game', mode: 'cinema' as const, winner: first };
  const rooms = [room, other, game];
  const read = vi
    .spyOn(standardRooms, 'winner')
    .mockResolvedValueOnce({ ...first, title: 'Выбор компании' })
    .mockResolvedValueOnce(null);
  function Screen({ active }: { active: boolean }) {
    const history = useHistoryWinners(rooms, active);
    return (
      active && (
        <History
          rooms={rooms}
          results={history.results}
          openRoom={vi.fn()}
          retryResults={history.retry}
        />
      )
    );
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Screen active={false} />));
    expect(read).not.toHaveBeenCalled();
    await act(async () => root.render(<Screen active />));
    expect(container.textContent).toContain('Победитель · Выбор компании');
    expect(container.textContent).toContain('Вариант не выбран');
    expect(read.mock.calls.map(([id]) => id)).toEqual([room.id, other.id]);
    await act(async () => root.render(<Screen active={false} />));
    await act(async () => root.render(<Screen active />));
    expect(container.textContent).toContain('Победитель · Выбор компании');
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it('shows a completed game without a winner as a result rather than the mode name', async () => {
  const game = { ...room, mode: 'cinema' as const, winner: null, reason: 'empty' as const };
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <History rooms={[game]} results={new Map()} openRoom={vi.fn()} retryResults={vi.fn()} />,
      ),
    );
    expect(container.querySelector('.history-info span')?.textContent).toBe('Вариант не выбран');
  } finally {
    await act(async () => root.unmount());
  }
});

it('shows an unavailable result separately and allows retry after Retry-After', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const rooms = [room];
  const read = vi
    .spyOn(standardRooms, 'winner')
    .mockRejectedValueOnce(new ApiError(429, 'Пауза', 30_000))
    .mockResolvedValueOnce(first);
  function Screen() {
    const history = useHistoryWinners(rooms, true);
    return (
      <History rooms={rooms} results={history.results} openRoom={vi.fn()} retryResults={history.retry} />
    );
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Screen />));
    expect(container.textContent).toContain('Итог пока недоступен');
    await act(async () => container.querySelector<HTMLButtonElement>('.button.secondary')?.click());
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(read).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(read).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Победитель · ' + first.title);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('moves focus into History when retrying removes the focused button', async () => {
  const pending = deferred<Card>();
  vi.spyOn(standardRooms, 'winner')
    .mockRejectedValueOnce(new ApiError(503, 'Временный сбой.'))
    .mockReturnValueOnce(pending.promise);
  const rooms = [room];
  function Screen() {
    const history = useHistoryWinners(rooms, true);
    return (
      <History rooms={rooms} results={history.results} openRoom={vi.fn()} retryResults={history.retry} />
    );
  }
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Screen />));
    const retry = container.querySelector<HTMLButtonElement>('.button.secondary')!;
    retry.focus();
    await act(async () => retry.click());
    expect(container.textContent).toContain('Загружаем итог…');
    expect(retry.isConnected).toBe(false);
    expect(document.activeElement).toBe(container.querySelector('h1'));
    await act(async () => pending.resolve(first));
    expect(container.textContent).toContain('Победитель · ' + first.title);
    expect(document.activeElement).toBe(container.querySelector('h1'));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  }
});

it.each(['room', 'history'] as const)(
  'shares Retry-After when changing from %s to the other view',
  async (firstView) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const rooms = [room];
    const closed = { ...room, status: 'closed' as const, owner_id: owner.id };
    const reader = createStandardResultsReader();
    const read = vi
      .spyOn(standardRooms, 'winner')
      .mockRejectedValueOnce(new ApiError(429, 'Пауза', 30_000))
      .mockResolvedValueOnce(first);
    function Screen({ view }: { view: 'room' | 'history' }) {
      const history = useHistoryWinners(rooms, view === 'history', undefined, reader);
      return view === 'history' ? (
        <History
          rooms={rooms}
          results={history.results}
          openRoom={vi.fn()}
          retryResults={history.retry}
        />
      ) : (
        <StandardRoomPage
          initial={{ data: closed }}
          resultsReader={reader}
          user={owner}
          goHome={vi.fn()}
        />
      );
    }
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () => root.render(<Screen view={firstView} />));
      expect(read).toHaveBeenCalledOnce();
      await act(async () => root.render(<Screen view={firstView === 'room' ? 'history' : 'room'} />));
      await act(async () => vi.advanceTimersByTimeAsync(29_999));
      expect(read).toHaveBeenCalledOnce();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(read).toHaveBeenCalledTimes(2);
      expect(container.textContent).toContain(first.title);
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it('keeps the slow result request while refreshing the list or retrying another row', async () => {
  const slow = deferred<Card | null>();
  const rooms = [
    { ...room, id: 'slow' },
    { ...room, id: 'failed' },
    { ...room, id: 'ready' },
  ];
  const read = vi
    .spyOn(standardRooms, 'winner')
    .mockReturnValueOnce(slow.promise)
    .mockRejectedValueOnce(new ApiError(503, 'Сбой'))
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(null);
  function Screen({ data }: { data: RoomSummary[] }) {
    const history = useHistoryWinners(data, true);
    return (
      <History rooms={data} results={history.results} openRoom={vi.fn()} retryResults={history.retry} />
    );
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Screen data={rooms} />));
    expect(read.mock.calls.map(([id]) => id)).toEqual(['slow', 'failed', 'ready']);
    expect(container.textContent).toContain(first.title);
    const signal = read.mock.calls[0][1]!;
    await act(async () => root.render(<Screen data={rooms.map((entry) => ({ ...entry }))} />));
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => container.querySelector<HTMLButtonElement>('.button.secondary')?.click());
    expect(read.mock.calls.map(([id]) => id)).toEqual(['slow', 'failed', 'ready', 'failed']);
    expect(signal.aborted).toBe(false);
    await act(async () => slow.resolve({ ...first, title: 'Отдельный результат' }));
    expect(container.textContent).toContain('Отдельный результат');
  } finally {
    await act(async () => root.unmount());
    slow.resolve(null);
    vi.restoreAllMocks();
  }
});
