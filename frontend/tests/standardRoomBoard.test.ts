import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, setAccessToken } from '../src/api';
import { utcDateTimeSchema } from '../src/dates';
import { loadStandardBoard } from '../src/standardRoomBoard';
import { standardRooms, type StandardVote } from '../src/standardRooms';
import { deferred } from './deferred';

const room = {
  id: 'room',
  owner_id: 'owner',
  title: 'Комната',
  status: 'open' as const,
  invite_code: 'ABC23456',
  created_at: '2026-12-01T22:00:00Z',
  deadline: '2026-12-01T23:00:08Z',
};

beforeEach(() => setAccessToken(''));

it('uses a corrected deadline if it differs from the previously observed deadline', async () => {
  const updated = { ...room, deadline: '2026-12-01T23:01:00Z' };
  const clock = { time: Date.parse(room.deadline), receivedAt: performance.now() };
  vi.spyOn(standardRooms, 'readBoardRoom')
    .mockResolvedValueOnce({ data: room, clock })
    .mockResolvedValue({ data: updated, clock });
  vi.spyOn(standardRooms, 'options').mockResolvedValue([]);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
  try {
    const signal = new AbortController().signal;
    await expect(loadStandardBoard(room.id, signal, { checkStatusFirst: true })).resolves.toMatchObject({
      status: 'finished',
    });
    await expect(
      loadStandardBoard(updated.id, signal, { opened: { data: updated } }),
    ).resolves.toMatchObject({ status: 'open', room: updated });
  } finally {
    vi.restoreAllMocks();
  }
});

it.each(['closed', 'deadline'] as const)(
  'keeps a room finished after reopening it with an older snapshot (%s)',
  async (finish) => {
    const clock = { time: Date.parse(room.deadline), receivedAt: performance.now() };
    const read = vi
      .spyOn(standardRooms, 'readBoardRoom')
      .mockResolvedValueOnce(
        finish === 'closed' ? { data: { ...room, status: 'closed' } } : { data: room, clock },
      );
    const options = vi.spyOn(standardRooms, 'options').mockResolvedValue([]);
    vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map());
    try {
      const signal = new AbortController().signal;
      await expect(
        loadStandardBoard(room.id, signal, { checkStatusFirst: true }),
      ).resolves.toMatchObject({
        status: 'finished',
      });
      read.mockResolvedValue({ data: room });
      await expect(
        loadStandardBoard(room.id, signal, { opened: { data: room } }),
      ).resolves.toMatchObject({
        status: 'finished',
      });
      expect(options).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  },
);

it.each([
  { deadline: '2026-12-01T23:00:08Z', status: 'finished' },
  { deadline: '2026-12-01T23:01:00Z', status: 'open' },
])('checks the current deadline $deadline before returning $status', async ({ deadline, status }) => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-12-01T23:15:00Z'));
  const delayedOptions = deferred<Awaited<ReturnType<typeof standardRooms.options>>>();
  const readRoom = vi
    .spyOn(standardRooms, 'readBoardRoom')
    .mockResolvedValueOnce({
      data: room,
      clock: { time: Date.parse('2026-12-01T23:00:00Z'), receivedAt: performance.now() },
    })
    .mockImplementationOnce(async () => ({
      data: { ...room, deadline },
      clock: { time: Date.parse('2026-12-01T23:00:08Z'), receivedAt: performance.now() },
    }));
  const getOptions = vi.spyOn(standardRooms, 'options').mockReturnValue(delayedOptions.promise);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map<string, StandardVote>());
  try {
    const board = loadStandardBoard('room', new AbortController().signal, { checkStatusFirst: true });
    await Promise.resolve();
    expect(getOptions).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(8_000);
    delayedOptions.resolve([]);
    await expect(board).resolves.toMatchObject({ status, room: { deadline } });
    expect(readRoom).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('waits for the closed status when the server does not send its time', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T23:15:00Z'));
  vi.spyOn(standardRooms, 'readBoardRoom')
    .mockResolvedValueOnce({ data: room })
    .mockResolvedValueOnce({ data: { ...room, status: 'closed' } });
  vi.spyOn(standardRooms, 'options').mockResolvedValue([]);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map<string, StandardVote>());
  try {
    const signal = new AbortController().signal;
    await expect(loadStandardBoard('room', signal)).resolves.toMatchObject({ status: 'open' });
    await expect(loadStandardBoard('room', signal)).resolves.toMatchObject({ status: 'finished' });
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('reports closure when an untimed room closes during the options request', async () => {
  const untimed = { ...room, deadline: null };
  const options = deferred<Awaited<ReturnType<typeof standardRooms.options>>>();
  const readRoom = vi
    .spyOn(standardRooms, 'readBoardRoom')
    .mockResolvedValueOnce({ data: { ...untimed, status: 'closed' } });
  vi.spyOn(standardRooms, 'options').mockReturnValue(options.promise);
  vi.spyOn(standardRooms, 'votes').mockResolvedValue(new Map<string, StandardVote>());
  try {
    const board = loadStandardBoard(untimed.id, new AbortController().signal);
    await Promise.resolve();
    expect(readRoom).not.toHaveBeenCalled();
    options.resolve([]);
    await expect(board).resolves.toMatchObject({ status: 'finished', room: { status: 'closed' } });
    expect(readRoom).toHaveBeenCalledOnce();
  } finally {
    vi.restoreAllMocks();
  }
});

it.each(['open', 'closed'] as const)(
  'checks current room status %s after the votes request fails',
  async (status) => {
    const untimed = { ...room, deadline: null };
    const failedVotes = new ApiError(503, 'Голоса временно недоступны.');
    vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValueOnce({ data: { ...untimed, status } });
    vi.spyOn(standardRooms, 'options').mockResolvedValue([]);
    vi.spyOn(standardRooms, 'votes').mockRejectedValue(failedVotes);

    try {
      const board = loadStandardBoard(untimed.id, new AbortController().signal);
      if (status === 'closed') {
        await expect(board).resolves.toMatchObject({ status: 'finished', room: { status } });
      } else {
        await expect(board).rejects.toBe(failedVotes);
      }
    } finally {
      vi.restoreAllMocks();
    }
  },
);

it.each([429, 503])('stops reading room metadata during a deck Retry-After (%i)', async (status) => {
  const limited = new ApiError(status, 'Пауза 30 секунд.', performance.now() + 30_000);
  const readRoom = vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: room });
  vi.spyOn(standardRooms, 'options').mockResolvedValue([]);
  vi.spyOn(standardRooms, 'votes').mockRejectedValue(limited);
  try {
    await expect(loadStandardBoard(room.id, new AbortController().signal)).rejects.toBe(limited);
    expect(readRoom).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});

it('normalizes naive SQLite dates and dates with an offset to the same UTC instant', () => {
  expect(utcDateTimeSchema.parse('2026-12-01T23:30:00')).toBe('2026-12-01T23:30:00.000Z');
  expect(utcDateTimeSchema.parse('2026-12-02T02:30:00+03:00')).toBe('2026-12-01T23:30:00.000Z');
  expect(utcDateTimeSchema.safeParse('нет даты').success).toBe(false);
});

it.each([true, false])(
  'reuses the opening snapshot and removes only cards with confirmed votes (%s)',
  async (voted) => {
    const untimed = { ...room, deadline: null };
    const latest = vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: untimed });
    const card = {
      id: 'new',
      title: 'Вариант',
      description: '',
      kind: null,
      image: null,
      tags: [],
      meta: '',
    };
    const list = vi.spyOn(standardRooms, 'options').mockResolvedValue([card]);
    vi.spyOn(standardRooms, 'votes').mockResolvedValue(
      new Map([[voted ? card.id : 'removed-card', 'like']]),
    );

    try {
      const signal = new AbortController().signal;
      await expect(
        loadStandardBoard(room.id, signal, { opened: { data: untimed } }),
      ).resolves.toMatchObject({
        status: 'open',
        options: [card],
        deck: voted ? [] : [card],
      });
      expect(latest).toHaveBeenCalledExactlyOnceWith(room.id, signal, undefined);
      expect(list).toHaveBeenCalledOnce();
    } finally {
      vi.restoreAllMocks();
    }
  },
);

it('skips the deck read when a deadline check already confirms closure', async () => {
  const clock = { time: Date.parse(room.deadline), receivedAt: performance.now() };
  const read = vi.spyOn(standardRooms, 'readBoardRoom').mockResolvedValue({ data: room, clock });
  const options = vi.spyOn(standardRooms, 'options');
  const votes = vi.spyOn(standardRooms, 'votes');
  try {
    const signal = new AbortController().signal;
    await expect(loadStandardBoard(room.id, signal, { checkStatusFirst: true })).resolves.toMatchObject({
      status: 'finished',
    });
    expect(read).toHaveBeenCalledExactlyOnceWith(room.id, signal, undefined);
    expect(options).not.toHaveBeenCalled();
    expect(votes).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});
