import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { setAccessToken } from '../src/api';
import { RoomMembers } from '../src/RoomParts';
import StandardRoomPage from '../src/StandardRoomPage';
import { standardRooms, type StandardRoom } from '../src/standardRooms';
import { SwipeHistoryDialog } from '../src/SwipeHistoryDialog';
import { deferred } from './deferred';

const user = { id: 'alice', name: 'Алиса', username: 'alice', avatar: null };
const room: StandardRoom = {
  id: 'r1',
  owner_id: user.id,
  title: 'Пятница',
  status: 'open',
  invite_code: 'ABC12345',
  created_at: '2026-12-01T12:00:00Z',
};
const base = '/api/v1/rooms/r1';
const options = [
  { id: 'a', room_id: room.id, title: 'Кино', description: 'Вечерний сеанс' },
  { id: 'b', room_id: room.id, title: 'Кафе', description: '' },
  { id: 'c', room_id: room.id, title: 'Театр', description: '' },
];

function mockRoom(readVotes: (signal?: AbortSignal | null) => Promise<Response>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => {
    if (path === base) return Response.json(room);
    if (path === base + '/options') return Response.json(options);
    if (path === base + '/me') return readVotes(init?.signal);
    if (path === base + '/results') return Response.json({ room_id: room.id, winner: null });
    throw new Error('Неожиданный запрос ' + path);
  });
}

async function renderRoom(status: StandardRoom['status'], onUnavailable = vi.fn()) {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <StandardRoomPage
        initial={{ data: { ...room, status } }}
        user={user}
        goHome={vi.fn()}
        onUnavailable={onUnavailable}
      />,
    ),
  );
  const click = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find(
      (item) => item.textContent?.trim().startsWith(label) || item.getAttribute('aria-label') === label,
    );
    if (!button) throw new Error('Нет кнопки «' + label + '»');
    await act(async () => button.click());
  };
  const close = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  return { container, click, close };
}

afterEach(() => {
  vi.restoreAllMocks();
  setAccessToken('');
});

it('shows only my confirmed votes, newest first, without fetching the open deck twice', async () => {
  const fetch = mockRoom(async () =>
    Response.json([
      { option_id: 'a', vote: 'yes', created_at: '2026-12-01T12:30:00Z' },
      { option_id: 'b', vote: 'dislike', created_at: '2026-12-01T13:00:00Z' },
    ]),
  );
  const { container, click, close } = await renderRoom('open');
  try {
    const panel = container.querySelector('.room-members');
    expect(panel?.textContent).toContain('Алиса');
    expect(panel?.textContent).toContain('Организатор');
    expect(panel?.textContent).toContain('Полный список участников пока недоступен');
    expect(panel?.querySelector('h2 span')).toBeNull();
    await click('Мои свайпы');
    const dialog = container.querySelector('dialog')!;
    const rows = () => [...dialog.querySelectorAll('li')].map((item) => item.textContent);
    expect(rows()).toEqual(['КафеПропуск', 'КиноВечерний сеансЛайк']);
    await click('Лайки');
    expect(rows()).toEqual(['КиноВечерний сеансЛайк']);
    await click('Пропуски');
    expect(rows()).toEqual(['КафеПропуск']);
    await click('Все');
    expect(rows()).toHaveLength(2);
    await click('Закрыть');
    expect(container.querySelector('dialog')).toBeNull();
    expect(container.querySelector('.swipe-card h3')?.textContent).toBe('Театр');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([base + '/options', base + '/me', base]);
  } finally {
    await close();
  }
});

it('retains accepted swipes during a stale read and prefers the next server choice', async () => {
  const old = [{ option_id: 'b', vote: 'dislike' }];
  const votes = vi.fn(async () => Response.json(old));
  mockRoom(votes);
  vi.spyOn(standardRooms, 'vote').mockResolvedValue({ option_id: 'a', vote: 'like' });
  const { container, click, close } = await renderRoom('open');
  try {
    await click('Лайк');
    expect(votes).toHaveBeenCalledTimes(2);
    await click('Мои свайпы');
    const rows = () => [...container.querySelectorAll('dialog li')].map((row) => row.textContent);
    expect(rows()).toEqual(['КиноВечерний сеансЛайк', 'КафеПропуск']);
    await click('Закрыть');
    votes.mockResolvedValueOnce(Response.json([{ option_id: 'a', vote: 'no' }, ...old]));
    await click('Обновить');
    await click('Мои свайпы');
    expect(rows()).toEqual(['КиноВечерний сеансПропуск', 'КафеПропуск']);
    await click('Закрыть');
    votes.mockResolvedValueOnce(Response.json([{ option_id: 'a', vote: 'no' }]));
    await click('Обновить');
    await click('Мои свайпы');
    expect(rows()).toEqual(['КиноВечерний сеансПропуск', 'КафеПропуск']);
  } finally {
    await close();
  }
});

it('does not count a vote after a lost response unless the server confirms it', async () => {
  mockRoom(async () => Response.json([]));
  vi.spyOn(standardRooms, 'vote').mockRejectedValue(new TypeError('Ответ потерян'));
  const { container, click, close } = await renderRoom('open');
  try {
    await click('Лайк');
    await click('Мои свайпы');
    expect(container.querySelector('dialog')?.textContent).toContain('Вы ещё не голосовали');
  } finally {
    await close();
  }
});

it('drops deleted cards even when another confirmed vote is missing from /me', async () => {
  const votes = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json([
        { option_id: 'a', vote: 'like' },
        { option_id: 'b', vote: 'no' },
      ]),
    )
    .mockResolvedValueOnce(Response.json([]));
  mockRoom(votes);
  const { container, click, close } = await renderRoom('open');
  try {
    const readOptions = standardRooms.options;
    vi.spyOn(standardRooms, 'options').mockImplementationOnce(async (...args) =>
      (await readOptions(...args)).filter(({ id }) => id !== 'a'),
    );
    await click('Обновить');
    await click('Мои свайпы');
    expect(container.querySelectorAll('dialog li')).toHaveLength(1);
    expect(container.querySelector('dialog li')?.textContent).toBe('КафеПропуск');
  } finally {
    await close();
  }
});

it.each([403, 404])('hides the results when reading history returns %s', async (status) => {
  mockRoom(async () => Response.json({ detail: 'Нет доступа' }, { status }));
  const unavailable = vi.fn();
  const { container, click, close } = await renderRoom('closed', unavailable);
  try {
    await click('Мои свайпы');
    expect(container.querySelector('h1')?.textContent).toBe('Комната больше недоступна');
    expect(container.querySelector('dialog, .room-members, .room-heading')).toBeNull();
    expect(unavailable).toHaveBeenCalledExactlyOnceWith(room.id);
  } finally {
    await close();
  }
});

it('loads closed-room history on demand and lets the user retry a failed read', async () => {
  const votes = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ detail: 'Сбой загрузки' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json([{ option_id: 'deleted', vote: 'no' }]));
  mockRoom(votes);
  const { container, click, close } = await renderRoom('closed');
  try {
    expect(votes).not.toHaveBeenCalled();
    await click('Мои свайпы');
    expect(container.querySelector('dialog [role=alert]')?.textContent).toBe('Сбой загрузки');
    await click('Повторить');
    expect(container.querySelector('dialog li')?.textContent).toBe('Вариант недоступенПропуск');
    await click('Лайки');
    expect(container.querySelector('dialog [role=status]')?.textContent).toBe('Нет лайков.');
    expect(votes).toHaveBeenCalledTimes(2);
  } finally {
    await close();
  }
});

it.each([200, 403])('ignores a late %s after the user reopens history', async (status) => {
  const slow = deferred<Response>();
  const votes = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValueOnce(Response.json([]));
  mockRoom(votes);
  const { container, click, close } = await renderRoom('closed');
  try {
    await click('Мои свайпы');
    expect(container.querySelector('dialog')?.textContent).toContain('Загружаем свайпы');
    await click('Закрыть');
    expect(votes.mock.calls[0][0].aborted).toBe(true);
    await click('Мои свайпы');
    const body = status === 200 ? [{ option_id: 'a', vote: 'like' }] : { detail: 'Нет доступа' };
    await act(async () => slow.resolve(Response.json(body, { status })));
    expect(container.querySelector('dialog')?.textContent).toContain('Вы ещё не голосовали');
    expect(container.querySelector('dialog li')).toBeNull();
  } finally {
    await close();
  }
});

it('resets the list position on filter change and keeps the filter when voting ends', async () => {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const data = {
    options: [],
    votes: new Map([
      ['a', 'like'],
      ['b', 'pass'],
    ] as const),
  };
  const response = deferred<typeof data>();
  const load = vi.fn(() => response.promise);
  const render = (finished: boolean) =>
    root.render(
      <SwipeHistoryDialog current={finished ? undefined : data} load={load} onClose={vi.fn()} />,
    );
  try {
    await act(async () => render(false));
    const list = () => container.querySelector('ul')!;
    list().scrollTop = 100;
    const filters = container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
    await act(async () => filters[1].click());
    expect(list().scrollTop).toBe(0);
    await act(async () => render(true));
    expect(load).toHaveBeenCalledOnce();
    await act(async () => response.resolve(data));
    expect(container.querySelector('[aria-pressed=true]')?.textContent).toContain('Лайки');
    expect(list().children).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('renders all members and their roles when a complete list is supplied', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    const owner = { id: 'bob', name: 'Борис', avatar: null };
    await act(async () =>
      root.render(<RoomMembers user={user} ownerId={owner.id} members={[user, owner]} />),
    );
    expect(container.querySelector('h2 span')?.textContent).toBe('2');
    expect(container.querySelector('.participant-name')?.textContent).toBe('АлисаУчастник');
    expect(container.querySelector('li:last-child .participant-name')?.textContent).toBe(
      'БорисОрганизатор',
    );
    expect(container.querySelector('.subtle')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it('respects the room read pause when reopening a rate-limited swipe history', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const votes = vi
    .fn()
    .mockResolvedValueOnce(Response.json({}, { status: 429, headers: { 'Retry-After': '10' } }))
    .mockResolvedValueOnce(Response.json([{ option_id: 'a', vote: 'like' }]));
  mockRoom(votes);
  const { container, click, close } = await renderRoom('closed');
  try {
    await click('Мои свайпы');
    await click('Закрыть');
    await click('Мои свайпы');
    await act(async () => vi.advanceTimersByTimeAsync(9_999));
    expect(votes).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(votes).toHaveBeenCalledTimes(2);
    expect(container.querySelector('dialog li')?.textContent).toContain('Лайк');
  } finally {
    await close();
    vi.useRealTimers();
  }
});
