import { expect, it, vi } from 'vitest';
import { ApiError, setAccessToken } from '../src/api';
import { createRoom, roomCreationNeedsVerification } from '../src/createRoom';
import type { RoomCreation } from '../src/roomPaths';
import { roomsApi, type OpenRoom } from '../src/rooms';
import type { RoomSummary } from '../src/types';
import { deferred } from './deferred';

const summary: RoomSummary = {
  id: 'existing',
  title: 'Вечер',
  invite_code: 'ABC23456',
  mode: null,
  status: 'lobby',
  created_at: '2026-12-01T22:00:00Z',
  finished_at: null,
  winner: null,
  participant_count: null,
  reason: null,
};
const created: OpenRoom = {
  kind: 'standard',
  room: {
    id: 'new',
    title: 'Повтор',
    owner_id: 'owner',
    invite_code: 'DEF23456',
    status: 'open',
    created_at: summary.created_at,
  },
};

it('does not apply an earlier session creation draft or rate limit to the new session', async () => {
  const draft = { kind: 'standard', title: 'Одинаковый черновик' } as const;
  const limit = new ApiError(503, 'Сбой создания.', performance.now() + 30_000);
  const write = vi.spyOn(roomsApi, 'create').mockRejectedValueOnce(limit).mockResolvedValue(created);
  const list = vi.spyOn(roomsApi, 'list').mockResolvedValue({ rooms: [] });
  try {
    setAccessToken('previous-session');
    await expect(createRoom(draft, new AbortController().signal)).rejects.toMatchObject({
      observation: 'unavailable',
    });
    expect(roomCreationNeedsVerification(draft)).toBe(true);
    setAccessToken('current-session');
    expect(roomCreationNeedsVerification(draft)).toBe(false);
    await expect(createRoom(draft, new AbortController().signal)).resolves.toBe(created);
    expect(write).toHaveBeenCalledTimes(2);
    expect(list).not.toHaveBeenCalled();
  } finally {
    setAccessToken('');
    vi.restoreAllMocks();
  }
});

it('does not let a late failure verify an earlier write with a new access token', async () => {
  const draft = { kind: 'standard', title: 'Черновик с поздним ответом' } as const;
  const response = deferred<void>();
  const write = vi
    .spyOn(roomsApi, 'create')
    .mockImplementationOnce(async () => {
      await response.promise;
      throw new Error('Потерянный ответ.');
    })
    .mockResolvedValue(created);
  const list = vi.spyOn(roomsApi, 'list').mockResolvedValue({ rooms: [] });
  try {
    setAccessToken('previous-session');
    const pending = createRoom(draft, new AbortController().signal).catch((error: unknown) => error);
    setAccessToken('current-session');
    const outcome = await createRoom(draft, new AbortController().signal).catch(
      (error: unknown) => error,
    );
    response.resolve();
    expect(await pending).toMatchObject({ name: 'AbortError' });
    expect(outcome).toBe(created);
    expect(write).toHaveBeenCalledTimes(2);
    expect(list).not.toHaveBeenCalled();
    expect(roomCreationNeedsVerification(draft)).toBe(false);
  } finally {
    response.resolve();
    setAccessToken('');
    vi.restoreAllMocks();
  }
});

it('allows a first creation when reading the room list is unavailable', async () => {
  const list = vi.spyOn(roomsApi, 'list').mockRejectedValue(new ApiError(503, 'Сбой чтения.'));
  const write = vi.spyOn(roomsApi, 'create').mockResolvedValue(created);
  const draft = { kind: 'standard', title: 'Первое создание' } as const;
  const signal = new AbortController().signal;
  try {
    await expect(createRoom(draft, signal)).resolves.toBe(created);
    expect(list).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledExactlyOnceWith(draft, signal);
  } finally {
    vi.restoreAllMocks();
  }
});

it('only checks the list while an unconfirmed room creation can still finish', async () => {
  const draft = { kind: 'standard', title: 'Повтор' } as const;
  vi.spyOn(roomsApi, 'list')
    .mockRejectedValueOnce(new ApiError(503, 'Сбой обновления.'))
    .mockResolvedValueOnce({ rooms: [] })
    .mockResolvedValueOnce({ rooms: [{ ...summary, title: draft.title }] });
  const write = vi.spyOn(roomsApi, 'create').mockRejectedValue(new Error('Связь потеряна.'));
  const signal = new AbortController().signal;
  try {
    await expect(createRoom(draft, signal)).rejects.toMatchObject({ observation: 'unavailable' });
    expect(roomCreationNeedsVerification(draft)).toBe(true);
    await expect(createRoom(draft, signal)).rejects.toMatchObject({ observation: 'missing' });
    await expect(createRoom(draft, signal)).rejects.toMatchObject({ observation: 'found' });
    expect(write).toHaveBeenCalledOnce();
  } finally {
    vi.restoreAllMocks();
  }
});

it.each(['write', 'verification'] as const)(
  'respects Retry-After from the %s during room creation recovery',
  async (source) => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const draft = { kind: 'standard', title: `Ограничение ${source}` } as const;
    const limit = new ApiError(source === 'write' ? 503 : 429, 'Повторите через 30 секунд.', 30_000);
    const write = vi
      .spyOn(roomsApi, 'create')
      .mockRejectedValueOnce(source === 'write' ? limit : new Error('Ответ потерян.'));
    const list = vi.spyOn(roomsApi, 'list');
    if (source === 'verification') list.mockRejectedValueOnce(limit);
    list.mockResolvedValue({ rooms: [{ ...summary, title: draft.title }] });
    const signal = new AbortController().signal;
    try {
      await expect(createRoom(draft, signal)).rejects.toMatchObject({ observation: 'unavailable' });
      expect(roomCreationNeedsVerification(draft)).toBe(true);
      await expect(createRoom(draft, signal, true)).rejects.toMatchObject({
        observation: 'unavailable',
      });
      await expect(createRoom({ ...draft, title: draft.title + ' с правкой' }, signal)).rejects.toBe(
        limit,
      );
      expect(write).toHaveBeenCalledOnce();
      expect(list).toHaveBeenCalledTimes(source === 'write' ? 0 : 1);
      vi.advanceTimersByTime(30_000);
      await expect(createRoom(draft, signal)).rejects.toMatchObject({ observation: 'found' });
      expect(write).toHaveBeenCalledOnce();
      expect(list).toHaveBeenCalledTimes(source === 'write' ? 1 : 2);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it('reconciles an aborted creation when the server saved it before navigation', async () => {
  const controller = new AbortController();
  const draft = { kind: 'standard', title: 'Отменённое чтение' } as const;
  vi.spyOn(roomsApi, 'list').mockResolvedValueOnce({ rooms: [{ ...summary, title: draft.title }] });
  const write = vi.spyOn(roomsApi, 'create').mockImplementation(async () => {
    controller.abort();
    throw controller.signal.reason;
  });

  try {
    await expect(createRoom(draft, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(createRoom(draft, new AbortController().signal)).rejects.toMatchObject({
      observation: 'found',
    });
    expect(write).toHaveBeenCalledTimes(1);
  } finally {
    vi.restoreAllMocks();
  }
});

it('allows a new submission after a definitive server rejection', async () => {
  const write = vi
    .spyOn(roomsApi, 'create')
    .mockRejectedValueOnce(new ApiError(422, 'Проверьте данные.'))
    .mockResolvedValueOnce(created);
  const draft = { kind: 'standard', title: 'Проверка данных' } as const;
  const signal = new AbortController().signal;
  try {
    await expect(createRoom(draft, signal)).rejects.toMatchObject({ status: 422 });
    expect(roomCreationNeedsVerification(draft)).toBe(false);
    await expect(createRoom(draft, signal)).resolves.toBe(created);
    expect(write).toHaveBeenCalledTimes(2);
  } finally {
    vi.restoreAllMocks();
  }
});

it('allows an explicit independent creation with the same title without unlocking ordinary checks', async () => {
  const draft = { kind: 'standard', title: 'Отдельная комната' } as const;
  vi.spyOn(roomsApi, 'list').mockResolvedValue({ rooms: [] });
  const write = vi
    .spyOn(roomsApi, 'create')
    .mockRejectedValueOnce(new Error('Связь потеряна.'))
    .mockRejectedValueOnce(new ApiError(422, 'Исправьте запрос.'))
    .mockResolvedValueOnce(created);
  const signal = new AbortController().signal;

  try {
    await expect(createRoom(draft, signal)).rejects.toMatchObject({ observation: 'missing' });
    await expect(createRoom(draft, signal, true)).rejects.toMatchObject({ status: 422 });
    await expect(createRoom(draft, signal)).rejects.toMatchObject({ observation: 'missing' });
    expect(write).toHaveBeenCalledTimes(2);
    await expect(createRoom(draft, signal, true)).resolves.toBe(created);
    expect(write).toHaveBeenCalledTimes(3);
    expect(roomCreationNeedsVerification(draft)).toBe(false);
  } finally {
    vi.restoreAllMocks();
  }
});

it('distinguishes game room drafts by every submitted filter value', async () => {
  const draft: RoomCreation = {
    kind: 'game',
    mode: 'places',
    title: 'Подборка',
    filters: {
      cuisine: 'italian',
      radius: 1500,
      genre: '',
      year_from: 1900,
      year_to: 2026,
    },
  };
  vi.spyOn(roomsApi, 'list').mockResolvedValue({ rooms: [] });
  const write = vi
    .spyOn(roomsApi, 'create')
    .mockRejectedValueOnce(new Error('Связь потеряна.'))
    .mockResolvedValueOnce(created);
  const signal = new AbortController().signal;

  try {
    await expect(createRoom(draft, signal)).rejects.toMatchObject({ observation: 'missing' });
    const { year_to, ...otherFilters } = draft.filters;
    const sameDraft = { ...draft, filters: { year_to, ...otherFilters } };
    expect(roomCreationNeedsVerification(sameDraft)).toBe(true);
    for (const edit of [
      { cuisine: 'japanese' },
      { radius: 5000 },
      { genre: 'драма' },
      { year_from: 2000 },
      { year_to: 2025 },
    ]) {
      expect(roomCreationNeedsVerification({ ...draft, filters: { ...draft.filters, ...edit } })).toBe(
        false,
      );
    }
    const another = { ...draft, filters: { ...draft.filters, cuisine: 'japanese', radius: 5000 } };
    await expect(createRoom(another, signal)).resolves.toBe(created);
    expect(write).toHaveBeenLastCalledWith(another, signal);
    expect(roomCreationNeedsVerification(draft)).toBe(true);
  } finally {
    vi.restoreAllMocks();
  }
});
