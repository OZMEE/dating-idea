import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, setAccessToken } from '../src/api';
import { roomsApi } from '../src/rooms';
import { standardRooms } from '../src/standardRooms';
import type { RoomSummary } from '../src/types';
import { useRoomList } from '../src/useRoomList';
import { deferred } from './deferred';

beforeEach(() => setAccessToken(''));

it('refreshes an untimed room when the page becomes visible and coalesces the focus event', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const room: RoomSummary = {
    id: 'foreground',
    title: 'Вечер',
    mode: null,
    status: 'lobby',
    invite_code: 'ABC23456',
    created_at: '2026-12-01T22:00:00Z',
    finished_at: null,
    participant_count: null,
    reason: null,
  };
  const read = vi
    .spyOn(roomsApi, 'list')
    .mockResolvedValueOnce({ rooms: [room] })
    .mockResolvedValueOnce({ rooms: [{ ...room, status: 'finished' }] });
  function Screen() {
    const { data } = useRoomList(true);
    return <output>{data?.[0]?.status}</output>;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Screen />));
    expect(container.textContent).toBe('lobby');
    visibility.mockReturnValue('hidden');
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(read).toHaveBeenCalledOnce();
    visibility.mockReturnValue('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(container.textContent).toBe('finished');
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('queues a fresh read on return when an older list request is still in flight', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const room: RoomSummary = {
    id: 'running-refresh',
    title: 'Вечер',
    mode: null,
    status: 'lobby',
    invite_code: 'ABC23456',
    created_at: '2026-12-01T22:00:00Z',
    finished_at: null,
    participant_count: null,
    reason: null,
  };
  const first = deferred<{ rooms: RoomSummary[] }>();
  const list = vi
    .spyOn(roomsApi, 'list')
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ rooms: [{ ...room, status: 'finished' }] });
  function Screen() {
    const { data } = useRoomList(true);
    return <output>{data?.[0]?.status}</output>;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Screen />));
    visibility.mockReturnValue('hidden');
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    visibility.mockReturnValue('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(list).toHaveBeenCalledOnce();
    expect(list.mock.calls[0][0].aborted).toBe(false);
    await act(async () => first.resolve({ rooms: [room] }));
    expect(list).toHaveBeenCalledTimes(2);
    expect(container.textContent).toBe('finished');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
it.each([false, true])(
  'refreshes the room list at each deadline (temporary failure: %s)',
  async (flaky) => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-12-02T03:00:00Z'));
    const room = {
      id: 'room',
      owner_id: 'owner',
      title: 'Вечер',
      status: 'open',
      invite_code: 'ABC23456',
      created_at: '2026-12-01T22:00:00Z',
      deadline: '2026-12-01T23:00:08Z',
    };
    const secondRoom = { ...room, id: 'second', deadline: '2026-12-01T23:00:12Z' };
    const serverStart = Date.parse('2026-12-01T23:00:00Z');
    const start = performance.now();
    const reply = async () =>
      Response.json([room, secondRoom], {
        headers: { Date: new Date(serverStart + performance.now() - start).toUTCString() },
      });
    const fetch = vi.fn(reply);
    if (flaky) {
      fetch.mockImplementationOnce(reply).mockResolvedValueOnce(Response.json({}, { status: 503 }));
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetch);

    function Probe() {
      const { data } = useRoomList(true);
      return <output>{data?.map(({ status }) => status).join(',')}</output>;
    }

    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () => root.render(<Probe />));
      expect(container.textContent).toBe('lobby,lobby');
      await act(async () => vi.advanceTimersByTimeAsync(8_000));
      if (flaky) {
        expect(container.textContent).toBe('lobby,lobby');
        await act(async () => vi.advanceTimersByTimeAsync(1_000));
      }
      expect(container.textContent).toBe('finished,lobby');
      await act(async () => vi.advanceTimersByTimeAsync(flaky ? 3_000 : 4_000));
      expect(container.textContent).toBe('finished,finished');
      expect(fetch).toHaveBeenCalledTimes(flaky ? 4 : 3);
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  },
);

it('keeps the room deadline after refreshing the list without a Date header', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const now = Date.parse('2026-12-01T23:00:00Z');
  const room = {
    id: 'preserved-deadline',
    owner_id: 'owner',
    title: 'Вечер',
    status: 'open',
    invite_code: 'ABC23456',
    created_at: new Date(now - 60_000).toISOString(),
    deadline: new Date(now + 4_000).toISOString(),
  };
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json([room], { headers: { Date: new Date(now).toUTCString() } }))
    .mockImplementation(async () => Response.json([room]));
  function Probe() {
    const { data, reload } = useRoomList(true);
    return (
      <>
        <output>{data?.[0]?.status}</output>
        <button onClick={reload}>Обновить</button>
      </>
    );
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    await act(async () => container.querySelector('button')?.click());
    expect(container.querySelector('output')?.textContent).toBe('lobby');
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(container.querySelector('output')?.textContent).toBe('finished');
    expect(fetch).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('keeps a room in the active list until its estimated deadline is confirmed', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const serverStart = Date.parse('2026-12-01T23:00:00Z');
  vi.setSystemTime(serverStart + 4 * 3_600_000);
  const room = {
    id: 'without-clock',
    owner_id: 'owner',
    title: 'Вечер',
    status: 'open',
    invite_code: 'ABC23456',
    created_at: new Date(serverStart).toISOString(),
    deadline: new Date(serverStart + 5_000).toISOString(),
  };
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json([room]))
    .mockResolvedValueOnce(
      Response.json([room], { headers: { Date: new Date(serverStart + 5_000).toUTCString() } }),
    );
  function Probe() {
    const { data } = useRoomList(true);
    return <output>{data?.[0]?.status}</output>;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Probe />));
    expect(container.textContent).toBe('lobby');
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(fetch).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(container.textContent).toBe('finished');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('caps retries after a failed deadline check at three attempts', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const read = vi
    .spyOn(roomsApi, 'list')
    .mockResolvedValueOnce({ rooms: [], refreshAt: performance.now() + 1_000 })
    .mockRejectedValue(new ApiError(503, 'Сбой обновления'));
  function Probe() {
    useRoomList(true);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<Probe />));
    for (const delay of [1_000, 1_000, 2_000, 4_000]) {
      await act(async () => vi.advanceTimersByTimeAsync(delay));
    }
    expect(read).toHaveBeenCalledTimes(5);
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(read).toHaveBeenCalledTimes(5);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('preserves the next deadline check after a failed manual refresh', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const room: RoomSummary = {
    id: 'preserved-reminder',
    title: 'Вечер',
    invite_code: 'XYZ12345',
    mode: null,
    status: 'lobby',
    created_at: '2026-12-01T22:00:00Z',
    finished_at: null,
    participant_count: null,
    reason: null,
    winner: null,
  };
  const read = vi
    .spyOn(roomsApi, 'list')
    .mockResolvedValueOnce({ rooms: [room], refreshAt: performance.now() + 5_000 })
    .mockRejectedValueOnce(new ApiError(503, 'Список пока недоступен.'))
    .mockResolvedValue({ rooms: [{ ...room, status: 'finished' }] });
  function Probe() {
    const { data, reload } = useRoomList(true);
    return (
      <>
        <output>{data?.[0]?.status}</output>
        <button onClick={reload}>Обновить</button>
      </>
    );
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    await act(async () => container.querySelector('button')?.click());
    await act(async () => vi.advanceTimersByTimeAsync(2_999));
    expect(read).toHaveBeenCalledTimes(2);
    expect(container.querySelector('output')?.textContent).toBe('lobby');
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(read).toHaveBeenCalledTimes(3);
    expect(container.querySelector('output')?.textContent).toBe('finished');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('uses the deadline as the end date only for rooms completed by time', async () => {
  const timed = {
    id: 'timed',
    owner_id: 'owner',
    title: 'Вечер',
    status: 'open',
    invite_code: 'ABC23456',
    created_at: '2026-12-01T22:00:00Z',
    deadline: '2026-12-02T03:00:00Z',
  };
  const manual = { ...timed, id: 'manual', status: 'closed' };
  const response = Response.json([timed, manual], {
    headers: { Date: 'Thu, 03 Dec 2026 10:00:00 GMT' },
  });
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
  try {
    const { rooms } = await standardRooms.list();
    expect(rooms).toMatchObject([
      { status: 'finished', finished_at: '2026-12-02T03:00:00.000Z' },
      { status: 'finished', finished_at: null },
    ]);
  } finally {
    vi.restoreAllMocks();
  }
});

it('shows a confirmed completion in the cached list after an unsuccessful refresh', async () => {
  const room: RoomSummary = {
    id: 'room',
    title: 'Вечер',
    invite_code: 'ABC23456',
    mode: null,
    status: 'lobby',
    created_at: '2026-12-01T22:00:00Z',
    finished_at: null,
    participant_count: null,
    winner: null,
    reason: null,
  };
  vi.spyOn(roomsApi, 'list')
    .mockResolvedValueOnce({ rooms: [room] })
    .mockRejectedValueOnce(new ApiError(503, 'Список пока недоступен.'));
  function Probe({ active }: { active: boolean }) {
    const { data, rememberFinished, error } = useRoomList(active);
    return (
      <>
        <output>
          {data?.[0]?.status} {error?.message}
        </output>
        <button onClick={() => rememberFinished(room.id, null)}>Завершить</button>
      </>
    );
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Probe active />));
    expect(container.querySelector('output')?.textContent?.trim()).toBe('lobby');
    await act(async () => root.render(<Probe active={false} />));
    await act(async () => container.querySelector('button')?.click());
    await act(async () => root.render(<Probe active />));
    expect(container.querySelector('output')?.textContent).toBe('finished Список пока недоступен.');
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it('removes an unavailable room from a cached list and accepts a later successful list', async () => {
  const room: RoomSummary = {
    id: 'room',
    title: 'Вечер',
    invite_code: 'ABC23456',
    mode: null,
    status: 'lobby',
    created_at: '2026-12-01T22:00:00Z',
    finished_at: null,
    participant_count: null,
    winner: null,
    reason: null,
  };
  vi.spyOn(roomsApi, 'list')
    .mockResolvedValueOnce({ rooms: [room] })
    .mockRejectedValueOnce(new ApiError(503, 'Список пока недоступен.'))
    .mockResolvedValueOnce({ rooms: [room] });
  function Probe({ active }: { active: boolean }) {
    const { data, rememberUnavailable, error, reload } = useRoomList(active);
    return (
      <>
        <output>
          {data?.[0]?.title ?? 'Пусто'} {error?.message}
        </output>
        <button id="remove" onClick={() => rememberUnavailable(room.id)}>
          Убрать
        </button>
        <button id="reload" onClick={reload}>
          Обновить
        </button>
      </>
    );
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Probe active />));
    expect(container.querySelector('output')?.textContent?.trim()).toBe('Вечер');
    await act(async () => root.render(<Probe active={false} />));
    await act(async () => container.querySelector<HTMLButtonElement>('#remove')?.click());
    await act(async () => root.render(<Probe active />));
    expect(container.querySelector('output')?.textContent).toBe('Пусто Список пока недоступен.');
    await act(async () => container.querySelector<HTMLButtonElement>('#reload')?.click());
    expect(container.querySelector('output')?.textContent?.trim()).toBe('Вечер');
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});
