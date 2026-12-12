import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, setAccessToken } from '../src/api';
import { gameRooms, type GameRoomSnapshot } from '../src/gameRooms';
import RoomPage from '../src/RoomPage';
import type { Room } from '../src/types';
import * as vk from '../src/vk';
import { deferred } from './deferred';
import { first, initialRoom, owner } from './gameRoomFixture';

beforeEach(() => setAccessToken(''));

it.each(['read', 'later socket', 'still present'] as const)(
  'checks a custom option after a lost DELETE response (%s)',
  async (source) => {
    const socket = { close: vi.fn() } as unknown as WebSocket;
    const lobby: Room = { ...initialRoom, custom_options: [first] };
    const removed: Room = { ...lobby, revision: 2, custom_options: [] };
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const write = vi
      .spyOn(gameRooms, 'removeOption')
      .mockRejectedValue(new ApiError(503, 'Ответ о варианте потерян.'));
    const read = vi
      .spyOn(gameRooms, 'get')
      .mockResolvedValue({ room: source === 'read' ? removed : lobby });
    const container = document.createElement('div');
    const root = createRoot(container);
    const removeButton = () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Удалить Вариант"]');
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
      );
      await act(async () => removeButton()?.click());
      expect(write).toHaveBeenCalledExactlyOnceWith(lobby.id, first.id);
      expect(read).toHaveBeenCalledOnce();
      if (source !== 'read') {
        expect(removeButton()).not.toBeNull();
        expect(container.querySelector('[role="alert"]')?.textContent).toBe('Ответ о варианте потерян.');
      }
      if (source === 'later socket') {
        await act(async () =>
          socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(removed) })),
        );
      }
      if (source !== 'still present') {
        expect(removeButton()).toBeNull();
        expect(container.querySelector('[role="alert"]')).toBeNull();
      }
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it.each(['read', 'socket', 'later socket'] as const)(
  'reconciles an uncertain readiness change using %s',
  async (source) => {
    const socket = { close: vi.fn() } as unknown as WebSocket;
    const guest = { ...owner, id: 'guest' };
    const lobby: Room = {
      ...initialRoom,
      participants: [{ ...guest, status: 'waiting' }],
    };
    const confirmed: Room = {
      ...lobby,
      revision: 2,
      participants: [{ ...guest, status: 'ready' }],
    };
    const response = deferred<void>();
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const ready = vi.spyOn(gameRooms, 'ready').mockImplementation(async () => {
      await response.promise;
      throw new ApiError(503, 'Ответ о готовности потерян.');
    });
    const read = vi.spyOn(gameRooms, 'get').mockResolvedValue({
      room: source === 'read' ? confirmed : lobby,
    });
    const publishReady = () =>
      socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(confirmed) }));
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: lobby }} user={guest} goHome={vi.fn()} />),
      );
      await act(async () => container.querySelector<HTMLButtonElement>('.start-area button')?.click());
      if (source === 'socket') await act(async () => publishReady());
      await act(async () => response.resolve());
      if (source === 'later socket') {
        expect(container.querySelector('[role="alert"]')?.textContent).toBe(
          'Ответ о готовности потерян.',
        );
        await act(async () => publishReady());
      }
      expect(read).toHaveBeenCalledTimes(source === 'socket' ? 0 : 1);
      expect(ready).toHaveBeenCalledExactlyOnceWith(lobby.id, true);
      expect(container.querySelector('.start-area button')?.textContent?.trim()).toBe(
        'Готовность подтверждена',
      );
      expect(container.querySelector('[role="alert"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it.each(['request failed', 'older revision'])(
  'unlocks start after a background read when the first check cannot verify it (%s)',
  async (firstCheck) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const socket = { close: vi.fn() } as unknown as WebSocket;
    const lobby = {
      ...initialRoom,
      revision: 2,
      participants: [{ ...owner, status: 'ready' as const }],
    };
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const start = vi.spyOn(gameRooms, 'start').mockRejectedValue(new TypeError('Ответ потерян.'));
    const read = vi
      .spyOn(gameRooms, 'get')
      .mockImplementationOnce(async () => {
        if (firstCheck === 'request failed') throw new ApiError(503, 'Сбой проверки.');
        return { room: { ...lobby, revision: 1 } };
      })
      .mockResolvedValue({ room: lobby });
    const container = document.createElement('div');
    const root = createRoot(container);
    const button = () => container.querySelector<HTMLButtonElement>('.start-area .primary');
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
      );
      await act(async () =>
        socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(lobby) })),
      );
      await act(async () => button()?.click());
      expect(read).toHaveBeenCalledOnce();
      expect(button()?.disabled).toBe(true);
      await act(async () => vi.advanceTimersByTimeAsync(30_000));
      expect(read).toHaveBeenCalledTimes(2);
      expect(button()?.disabled).toBe(false);
      expect(container.querySelector('.resource-error [role="alert"]')).toBeNull();
      expect(start).toHaveBeenCalledOnce();
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it('does not start places after a participant cancels readiness during geolocation', async () => {
  const guest = { id: 'guest', name: 'Участник', avatar: null, status: 'ready' as const };
  const lobby = {
    ...initialRoom,
    mode: 'places' as const,
    participant_count: 2,
    participants: [{ ...owner, status: 'ready' as const }, guest],
  };
  const location = deferred<{ latitude: number; longitude: number }>();
  const socket = { close: vi.fn() } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  vi.spyOn(vk, 'coordinates').mockReturnValue(location.promise);
  const start = vi.spyOn(gameRooms, 'start');
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
    );
    await act(async () => container.querySelector<HTMLButtonElement>('.start-area .primary')?.click());
    await act(async () =>
      socket.onmessage?.(
        new MessageEvent('message', {
          data: JSON.stringify({
            ...lobby,
            revision: 2,
            participants: [lobby.participants[0], { ...guest, status: 'waiting' }],
          }),
        }),
      ),
    );
    await act(async () => location.resolve({ latitude: 55.75, longitude: 37.61 }));
    expect(start).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLButtonElement>('.start-area .primary')?.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it.each(['already started', 'read unavailable', 'still in lobby'] as const)(
  'checks status before allowing a second start after a lost response (%s)',
  async (outcome) => {
    const check = deferred<void>();
    const lobby = { ...initialRoom, participants: [{ ...owner, status: 'ready' as const }] };
    const voting: Room = { ...lobby, status: 'voting', revision: 2, deck: [first], total: 1 };
    vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
    const start = vi
      .spyOn(gameRooms, 'start')
      .mockRejectedValueOnce(new TypeError('Ответ потерян.'))
      .mockResolvedValue({ room: voting });
    const read = vi
      .spyOn(gameRooms, 'get')
      .mockImplementationOnce(async () => {
        await check.promise;
        if (outcome === 'read unavailable') throw new ApiError(503, 'Сбой проверки.');
        return { room: outcome === 'still in lobby' ? lobby : voting };
      })
      .mockResolvedValue({ room: voting });
    const container = document.createElement('div');
    const root = createRoot(container);
    const startButton = () => container.querySelector<HTMLButtonElement>('.start-area .primary');
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
      );
      await act(async () => startButton()?.click());
      expect(read).toHaveBeenCalledOnce();
      expect(startButton()?.disabled).toBe(true);
      await act(async () => check.resolve());
      if (outcome === 'read unavailable') {
        expect(startButton()?.disabled).toBe(true);
        await act(async () =>
          container.querySelector<HTMLButtonElement>('.resource-error button')?.click(),
        );
        expect(read).toHaveBeenCalledTimes(2);
      } else if (outcome === 'still in lobby') {
        expect(startButton()?.disabled).toBe(false);
        await act(async () => startButton()?.click());
      }
      expect(start).toHaveBeenCalledTimes(outcome === 'still in lobby' ? 2 : 1);
      expect(container.querySelector('.swipe-card h3')?.textContent).toBe(first.title);
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it.each(['ready', 'start'] as const)(
  'reconciles an uncertain %s only after the write Retry-After expires',
  async (action) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const guest = { ...owner, id: 'guest' };
    const user = action === 'ready' ? guest : owner;
    const lobby: Room = {
      ...initialRoom,
      participants: [{ ...user, status: action === 'ready' ? 'waiting' : 'ready' }],
    };
    const committed: Room =
      action === 'ready'
        ? { ...lobby, revision: 2, participants: [{ ...user, status: 'ready' }] }
        : { ...lobby, revision: 2, status: 'voting', deck: [first], total: 1 };
    const limit = new ApiError(503, 'Сервер запросил паузу.', 5_000);
    vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
    const write =
      action === 'ready'
        ? vi.spyOn(gameRooms, 'ready').mockRejectedValue(limit)
        : vi.spyOn(gameRooms, 'start').mockRejectedValue(limit);
    const read = vi.spyOn(gameRooms, 'get').mockResolvedValue({ room: committed });
    const container = document.createElement('div');
    const root = createRoot(container);
    const button = () => container.querySelector<HTMLButtonElement>('.start-area button');
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: lobby }} user={user} goHome={vi.fn()} />),
      );
      await act(async () => button()?.click());
      await act(async () => button()?.click());
      await act(async () => vi.advanceTimersByTimeAsync(4_999));
      expect(write).toHaveBeenCalledOnce();
      expect(read).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(read).toHaveBeenCalledOnce();
      expect(write).toHaveBeenCalledOnce();
      if (action === 'ready') {
        expect(button()?.textContent?.trim()).toBe('Готовность подтверждена');
      } else {
        expect(container.querySelector('.swipe-card h3')?.textContent).toBe(first.title);
      }
      expect(container.querySelector('[role="alert"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it('keeps the game settings draft and exposes manual recovery inside the dialog after checking access fails', async () => {
  const check = deferred<void>();
  const room = { ...initialRoom, id: 'settings-draft' };
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  const update = vi
    .spyOn(gameRooms, 'update')
    .mockRejectedValueOnce(new ApiError(403, 'Настройки недоступны.'))
    .mockResolvedValueOnce({ room: { ...room, revision: 2, title: 'Черновик' } });
  vi.spyOn(gameRooms, 'get')
    .mockImplementationOnce(async () => {
      await check.promise;
      throw new ApiError(503, 'Сбой проверки.');
    })
    .mockResolvedValue({ room });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    await act(async () => container.querySelector<HTMLButtonElement>('.room-heading button')?.click());
    const dialog = container.querySelector('dialog')!;
    const title = dialog.querySelector<HTMLInputElement>('input')!;
    const form = dialog.querySelector('form')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(title, 'Черновик');
      title.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => form.requestSubmit());
    expect(dialog.open).toBe(true);
    expect(title.value).toBe('Черновик');
    expect(title.disabled).toBe(true);
    await act(async () => check.resolve());
    expect(dialog.querySelector('.resource-error [role="alert"]')?.textContent).toContain(
      'Сбой проверки.',
    );
    await act(async () => dialog.querySelector<HTMLButtonElement>('.resource-error button')?.click());
    expect(title.disabled).toBe(false);
    expect(title.value).toBe('Черновик');
    await act(async () => form.requestSubmit());
    expect(update).toHaveBeenNthCalledWith(2, room.id, 'Черновик', room.filters);
    expect(container.querySelector('h1')?.textContent?.trim()).toBe('Черновик');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  }
});

it.each(['read', 'socket', 'mismatch', 'rate limited'] as const)(
  'reconciles an uncertain game settings save (%s)',
  async (source) => {
    const lobby: Room = { ...initialRoom, mode: 'places' };
    const title = 'Пятничная встреча';
    const filters = { ...lobby.filters, radius: 3000 };
    const confirmed: Room = { ...lobby, revision: 2, title, filters };
    const response = deferred<void>();
    const socket = { close: vi.fn() } as unknown as WebSocket;
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const write = vi.spyOn(gameRooms, 'update').mockImplementation(async () => {
      await response.promise;
      throw new ApiError(
        503,
        'Ответ о настройках потерян.',
        source === 'rate limited' ? performance.now() + 30_000 : undefined,
      );
    });
    const read = vi.spyOn(gameRooms, 'get').mockResolvedValue({
      room: source === 'mismatch' ? { ...confirmed, filters: lobby.filters } : confirmed,
    });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
      );
      await act(async () =>
        [...container.querySelectorAll('button')]
          .find((button) => button.textContent?.trim() === 'Настройки')
          ?.click(),
      );
      const field = container.querySelector<HTMLInputElement>('dialog input')!;
      const radius = container.querySelectorAll<HTMLSelectElement>('dialog select')[1];
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, title);
        field.dispatchEvent(new Event('input', { bubbles: true }));
        radius.value = String(filters.radius);
        radius.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await act(async () => container.querySelector<HTMLFormElement>('dialog form')?.requestSubmit());
      expect(write).toHaveBeenCalledExactlyOnceWith(lobby.id, title, filters);
      if (source === 'socket') {
        await act(async () =>
          socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(confirmed) })),
        );
      }
      await act(async () => response.resolve());
      expect(read).toHaveBeenCalledTimes(source === 'read' || source === 'mismatch' ? 1 : 0);
      if (source === 'read' || source === 'socket') {
        expect(container.querySelector('dialog')).toBeNull();
        expect(container.querySelector('h1')?.textContent).toBe(title);
        expect(container.querySelector('[role="alert"]')).toBeNull();
      } else {
        expect(container.querySelector('dialog [role="alert"]')?.textContent).toBe(
          'Ответ о настройках потерян.',
        );
        expect(field.value).toBe(title);
        expect(radius.value).toBe(String(filters.radius));
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.restoreAllMocks();
    }
  },
);

it.each([false, true])(
  'checks the current settings before retrying after late confirmation (draft edited: %s)',
  async (edited) => {
    const title = 'Позднее подтверждение';
    const revised = 'Новая правка';
    const lobby = { ...initialRoom, title: 'Исходное название' };
    const committed = { ...lobby, revision: 2, title };
    const socket = { close: vi.fn() } as unknown as WebSocket;
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const write = vi
      .spyOn(gameRooms, 'update')
      .mockRejectedValueOnce(new Error('Ответ потерян.'))
      .mockResolvedValue({ room: { ...committed, revision: 3, title: revised } });
    vi.spyOn(gameRooms, 'get').mockResolvedValue({ room: lobby });
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
      );
      await act(async () => container.querySelector<HTMLButtonElement>('.room-heading button')?.click());
      const field = container.querySelector<HTMLInputElement>('dialog input')!;
      const form = container.querySelector<HTMLFormElement>('dialog form')!;
      function enter(value: string) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await act(async () => enter(title));
      await act(async () => form.requestSubmit());
      expect(container.querySelector('dialog [role="alert"]')?.textContent).toBe('Ответ потерян.');
      if (edited) await act(async () => enter(revised));
      await act(async () =>
        socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(committed) })),
      );
      expect(field.value).toBe(edited ? revised : title);
      await act(async () => form.requestSubmit());
      expect(write.mock.calls).toEqual(
        edited
          ? [
              [lobby.id, title, lobby.filters],
              [lobby.id, revised, lobby.filters],
            ]
          : [[lobby.id, title, lobby.filters]],
      );
      expect(container.querySelector('dialog')).toBeNull();
      expect(container.querySelector('h1')?.textContent).toBe(edited ? revised : title);
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it.each(['settings', 'option'] as const)(
  'keeps the voting rules open after a late lobby %s response',
  async (action) => {
    const lobby = { ...initialRoom, id: 'late-lobby-' + action };
    const voting: Room = { ...lobby, status: 'voting', revision: 3, deck: [first], total: 1 };
    const response = deferred<void>();
    const socket = { close: vi.fn() } as unknown as WebSocket;
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    vi.spyOn(gameRooms, 'get').mockResolvedValue({ room: voting });
    const write =
      action === 'settings'
        ? vi.spyOn(gameRooms, 'update').mockImplementation(async () => {
            await response.promise;
            return { room: { ...lobby, revision: 2, title: 'Мой вариант' } };
          })
        : vi.spyOn(gameRooms, 'addOption').mockImplementation(async () => {
            await response.promise;
            return { id: 'my-option' };
          });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const button = (label: string) =>
      [...container.querySelectorAll('button')].find(({ textContent }) => textContent?.trim() === label);
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
      );
      await act(async () => button(action === 'settings' ? 'Настройки' : 'Добавить')?.click());
      const field = container.querySelector<HTMLInputElement>('dialog input')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          field,
          'Мой вариант',
        );
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => container.querySelector<HTMLFormElement>('dialog form')?.requestSubmit());
      expect(write).toHaveBeenCalledOnce();
      await act(async () =>
        socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(voting) })),
      );
      await act(async () => button('Правила')?.click());
      const rules = container.querySelector('dialog[aria-label="Правила голосования"]');
      expect(rules).not.toBeNull();
      await act(async () => response.resolve());
      expect(container.querySelector('dialog')).toBe(rules);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.restoreAllMocks();
    }
  },
);

it('closes the settings form when the organizer changes and keeps it closed if the role returns', async () => {
  const guest = { ...owner, id: 'guest', name: 'Другой организатор', status: 'ready' as const };
  const lobby = {
    ...initialRoom,
    participants: [{ ...owner, status: 'ready' as const }, guest],
    participant_count: 2,
  };
  const socket = { close: vi.fn() } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  const write = vi.spyOn(gameRooms, 'update');
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const settings = () =>
    [...container.querySelectorAll('button')].find(
      ({ textContent }) => textContent?.trim() === 'Настройки',
    );
  const send = (snapshot: Room) =>
    socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(snapshot) }));
  try {
    await act(async () =>
      root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
    );
    await act(async () => settings()?.click());
    expect(container.querySelector('dialog')).not.toBeNull();
    await act(async () => send({ ...lobby, revision: 2, owner_id: guest.id }));
    expect(settings()).toBeUndefined();
    expect(container.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('h1'));
    expect(write).not.toHaveBeenCalled();
    await act(async () => send({ ...lobby, revision: 3 }));
    expect(settings()).toBeDefined();
    expect(container.querySelector('dialog')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  }
});

it('shows a winner without assigning a reason missing from the snapshot', async () => {
  const room: Room = { ...initialRoom, status: 'finished', winner: first, reason: null };
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    expect(container.querySelector('.result-panel h2')?.textContent).toBe('Есть победитель!');
    expect(container.querySelector('.result-panel')?.textContent).toContain(first.title);
    expect(container.textContent).not.toContain('набрал больше');
  } finally {
    await act(async () => root.unmount());
  }
});

it.each(['vote', 'navigation'] as const)(
  'makes the automatic result accessible when focus was in %s',
  async (focus) => {
    const room: Room = {
      ...initialRoom,
      id: 'accessible-game-result',
      status: 'voting',
      deck: [first],
      total: 1,
    };
    const socket = { close: vi.fn() } as unknown as WebSocket;
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <>
            <button id="nav">Навигация</button>
            <RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />
          </>,
        ),
      );
      const navigation = container.querySelector<HTMLButtonElement>('#nav')!;
      const button =
        focus === 'vote' ? container.querySelector<HTMLButtonElement>('.vote-button.like')! : navigation;
      button.focus();
      expect(document.activeElement).toBe(button);
      await act(async () =>
        socket.onmessage?.(
          new MessageEvent('message', {
            data: JSON.stringify({
              ...room,
              status: 'finished',
              revision: 2,
              reason: 'score',
              winner: first,
              deck: [],
            }),
          }),
        ),
      );
      const heading = container.querySelector('.result-panel h2');
      const describedBy = heading?.getAttribute('aria-describedby');
      const announcement = container.querySelector('p[role="status"].visually-hidden');
      expect(heading?.textContent).toBe('Есть победитель!');
      expect(document.getElementById(describedBy ?? '')?.textContent).toBe(first.title);
      expect(document.activeElement).toBe(focus === 'vote' ? heading : navigation);
      expect(announcement?.textContent).toBe(focus === 'vote' ? '' : `Есть победитель! ${first.title}`);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.restoreAllMocks();
    }
  },
);

it('lets a waiting owner become ready before starting the game', async () => {
  const lobby = { ...initialRoom, participants: [{ ...owner, status: 'waiting' as const }] };
  const readyRoom = {
    ...lobby,
    revision: 2,
    participants: [{ ...owner, status: 'ready' as const }],
  };
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  const ready = vi.spyOn(gameRooms, 'ready').mockResolvedValue({ room: readyRoom });
  const start = vi.spyOn(gameRooms, 'start').mockResolvedValue({
    room: { ...readyRoom, revision: 3, status: 'voting', deck: [first], total: 1 },
  });
  const container = document.createElement('div');
  const root = createRoot(container);
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find(({ textContent }) => textContent?.trim() === label);
  try {
    await act(async () =>
      root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
    );
    expect(button('Начать голосование')?.disabled).toBe(true);
    await act(async () => button('Я готов')?.click());
    expect(ready).toHaveBeenCalledExactlyOnceWith(lobby.id, true);
    expect(button('Я готов')).toBeUndefined();
    expect(button('Начать голосование')?.disabled).toBe(false);
    await act(async () => button('Начать голосование')?.click());
    expect(start).toHaveBeenCalledExactlyOnceWith(lobby.id, {});
    expect(container.querySelector('.swipe-card h3')?.textContent).toBe(first.title);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it.each(['empty', 'partial', 'missing owner'] as const)(
  'blocks starting with an incomplete roster (%s) and unlocks after a complete snapshot',
  async (incomplete) => {
    const organizer = { ...owner, status: 'ready' as const };
    const guest = { ...organizer, id: 'guest' };
    const full = { ...initialRoom, participants: [organizer, guest], participant_count: 2 };
    const rosters = {
      empty: [],
      partial: [organizer],
      'missing owner': [guest, { ...guest, id: 'another-guest' }],
    };
    const socket = { close: vi.fn() } as unknown as WebSocket;
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const start = vi.spyOn(gameRooms, 'start').mockResolvedValue({
      room: { ...full, status: 'voting', revision: full.revision + 2, deck: [first], total: 1 },
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    const button = () => container.querySelector<HTMLButtonElement>('.start-area .primary')!;
    try {
      const lobby = { ...full, participants: rosters[incomplete] };
      await act(async () =>
        root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
      );
      expect(button().disabled).toBe(true);
      await act(async () => button().click());
      expect(start).not.toHaveBeenCalled();
      await act(async () =>
        socket.onmessage?.(
          new MessageEvent('message', {
            data: JSON.stringify({ ...full, revision: full.revision + 1 }),
          }),
        ),
      );
      expect(button().disabled).toBe(false);
      await act(async () => button().click());
      expect(start).toHaveBeenCalledExactlyOnceWith(full.id, {});
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it('waits for the guest readiness status and does not confuse a partial roster with an empty room', async () => {
  const organizer = { ...owner, status: 'ready' as const };
  const guest = { ...organizer, id: 'guest', status: 'waiting' as const };
  const partial = { ...initialRoom, participants: [organizer], participant_count: 2 };
  const full = { ...partial, revision: 2, participants: [organizer, guest] };
  const socket = { close: vi.fn() } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  const write = vi.spyOn(gameRooms, 'ready').mockResolvedValue({
    room: { ...full, revision: 3, participants: [organizer, { ...guest, status: 'ready' }] },
  });
  const container = document.createElement('div');
  const root = createRoot(container);
  const readiness = () => container.querySelector<HTMLButtonElement>('.start-area button');
  try {
    await act(async () =>
      root.render(<RoomPage initial={{ room: partial }} user={guest} goHome={vi.fn()} />),
    );
    expect(readiness()?.disabled).toBe(true);
    expect(container.querySelector('.participants')?.textContent).not.toContain(
      'чтобы друзья появились в лобби',
    );
    await act(async () => readiness()?.click());
    expect(write).not.toHaveBeenCalled();
    await act(async () =>
      socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(full) })),
    );
    expect(readiness()?.disabled).toBe(false);
    await act(async () => readiness()?.click());
    expect(write).toHaveBeenCalledExactlyOnceWith(full.id, true);
    expect(readiness()?.textContent?.trim()).toBe('Готовность подтверждена');
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it.each([false, true])(
  'keeps a rejoined guest after the earlier removal settles (response lost: %s)',
  async (lost) => {
    const organizer = { ...owner, status: 'ready' as const };
    const guest = { ...organizer, id: 'guest', name: 'Друг', status: 'waiting' as const };
    const lobby = { ...initialRoom, participants: [organizer, guest], participant_count: 2 };
    const removed = { ...lobby, revision: 2, participants: [organizer], participant_count: 1 };
    const rejoined = { ...lobby, revision: 3 };
    const response = deferred<void>();
    const socket = { close: vi.fn() } as unknown as WebSocket;
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const write = vi.spyOn(gameRooms, 'removeParticipant').mockImplementation(async () => {
      await response.promise;
      if (lost) throw new ApiError(503, 'Ответ потерян.');
    });
    const get = vi.spyOn(gameRooms, 'get').mockResolvedValue({ room: removed });
    const container = document.createElement('div');
    const root = createRoot(container);
    const send = (snapshot: Room) =>
      socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(snapshot) }));
    const remove = () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Удалить из лобби — Друг"]');
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
      );
      await act(async () => remove()?.click());
      expect(write).toHaveBeenCalledExactlyOnceWith(lobby.id, guest.id);
      await act(async () => {
        send(removed);
        send(rejoined);
      });
      expect(remove()).not.toBeNull();
      await act(async () => response.resolve());
      expect(remove()).not.toBeNull();
      expect(container.querySelector<HTMLButtonElement>('.start-area .primary')?.disabled).toBe(true);
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(get).toHaveBeenCalledTimes(lost ? 0 : 1);
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it('keeps a removed member hidden during an old read and restores a rejoined member from a fresh read', async () => {
  vi.useFakeTimers();
  const guest = { id: 'guest', name: 'Друг', avatar: null, status: 'waiting' as const };
  const room = { ...initialRoom, participants: [guest], participant_count: 1 };
  const obsolete = deferred<GameRoomSnapshot>();
  const socket = { close: vi.fn() } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  vi.spyOn(gameRooms, 'removeParticipant').mockResolvedValue(undefined);
  const read = vi
    .spyOn(gameRooms, 'get')
    .mockReturnValueOnce(obsolete.promise)
    .mockResolvedValueOnce({
      room: {
        ...room,
        revision: 3,
        participants: [{ ...guest, status: 'ready' }],
      },
    });
  const container = document.createElement('div');
  const root = createRoot(container);
  const removeButton = () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Удалить из лобби — Друг"]');
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    await act(async () => {
      socket.onclose?.call(socket, new CloseEvent('close', { code: 1001 }));
    });
    await act(async () => removeButton()?.click());
    expect(removeButton()).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);

    await act(async () => obsolete.resolve({ room: { ...room, revision: 2 } }));
    expect(read).toHaveBeenCalledTimes(2);
    expect(removeButton()).not.toBeNull();
    expect(container.querySelector('.member-status')?.textContent).toBe('Готов');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each(['confirmed', 'partial then socket', 'still present'] as const)(
  'checks the roster after a lost participant removal response (%s)',
  async (source) => {
    const organizer = { ...owner, status: 'ready' as const };
    const guest = { id: 'guest', name: 'Друг', avatar: null, status: 'waiting' as const };
    const lobby = { ...initialRoom, participants: [organizer, guest], participant_count: 2 };
    const removed = { ...lobby, revision: 3, participants: [organizer], participant_count: 1 };
    const partial = { ...removed, revision: 2, participant_count: 2 };
    const socket = { close: vi.fn() } as unknown as WebSocket;
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    const write = vi
      .spyOn(gameRooms, 'removeParticipant')
      .mockRejectedValue(new ApiError(503, 'Ответ об удалении потерян.'));
    const read = vi.spyOn(gameRooms, 'get').mockResolvedValue({
      room: source === 'confirmed' ? removed : source === 'partial then socket' ? partial : lobby,
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    const start = () => container.querySelector<HTMLButtonElement>('.start-area .primary');
    const alert = () => container.querySelector('[role="alert"]');
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
      );
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[aria-label="Удалить из лобби — Друг"]')?.click(),
      );
      expect(write).toHaveBeenCalledExactlyOnceWith(lobby.id, guest.id);
      expect(read).toHaveBeenCalledOnce();
      if (source !== 'confirmed') {
        expect(alert()?.textContent).toBe('Ответ об удалении потерян.');
        expect(start()?.disabled).toBe(true);
      }
      if (source === 'partial then socket') {
        await act(async () =>
          socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(removed) })),
        );
      }
      if (source !== 'still present') {
        expect(alert()).toBeNull();
        expect(start()?.disabled).toBe(false);
      }
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it('returns home after a lost leave response followed by confirmed loss of room access', async () => {
  const guest = { ...owner, id: 'guest' };
  const room = { ...initialRoom, participants: [{ ...guest, status: 'waiting' as const }] };
  const goHome = vi.fn();
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  const leave = vi.spyOn(gameRooms, 'removeParticipant').mockRejectedValue(new Error('Ответ потерян.'));
  const read = vi
    .spyOn(gameRooms, 'get')
    .mockRejectedValue(new ApiError(403, 'Участник уже покинул комнату.'));
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={guest} goHome={goHome} />));
    await act(async () => container.querySelector<HTMLButtonElement>('.participants > button')?.click());
    expect(leave).toHaveBeenCalledExactlyOnceWith(room.id, guest.id);
    expect(read).toHaveBeenCalledOnce();
    expect(goHome).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it('keeps a removed participant hidden when a post-DELETE read returns the same revision', async () => {
  const guest = { id: 'guest', name: 'Друг', avatar: null, status: 'waiting' as const };
  const organizer = { ...owner, status: 'ready' as const };
  const lobby = { ...initialRoom, revision: 7, participants: [organizer, guest], participant_count: 2 };
  const rejoined = { ...lobby, revision: 9 };
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  const remove = vi.spyOn(gameRooms, 'removeParticipant').mockResolvedValue(undefined);
  const read = vi
    .spyOn(gameRooms, 'get')
    .mockResolvedValueOnce({ room: lobby })
    .mockResolvedValueOnce({ room: rejoined });
  const container = document.createElement('div');
  const root = createRoot(container);
  const removeButton = () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Удалить из лобби — Друг"]');
  const start = () => container.querySelector<HTMLButtonElement>('.start-area .primary');
  try {
    await act(async () =>
      root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
    );
    expect(start()?.disabled).toBe(true);
    await act(async () => removeButton()?.click());
    expect(remove).toHaveBeenCalledExactlyOnceWith(lobby.id, guest.id);
    expect(read).toHaveBeenCalledOnce();
    expect(removeButton()).toBeNull();
    expect(start()?.disabled).toBe(false);

    await act(async () =>
      [...container.querySelectorAll('button')]
        .find((item) => item.textContent?.trim() === 'Обновить комнату')
        ?.click(),
    );
    expect(removeButton()).not.toBeNull();
    expect(start()?.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it('allows start after a confirmed participant removal even if the room check fails', async () => {
  const guest = { id: 'guest', name: 'Друг', avatar: null, status: 'waiting' as const };
  const lobby = {
    ...initialRoom,
    participant_count: 2,
    participants: [{ ...owner, status: 'ready' as const }, guest],
  };
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  vi.spyOn(gameRooms, 'removeParticipant').mockResolvedValue(undefined);
  vi.spyOn(gameRooms, 'get').mockRejectedValue(new ApiError(503, 'Сбой обновления.'));
  const start = vi.spyOn(gameRooms, 'start').mockResolvedValue({
    room: {
      ...lobby,
      revision: 2,
      status: 'voting',
      participants: [lobby.participants[0]],
      deck: [first],
    },
  });
  const container = document.createElement('div');
  const root = createRoot(container);
  const button = () => container.querySelector<HTMLButtonElement>('.start-area .primary');
  try {
    await act(async () =>
      root.render(<RoomPage initial={{ room: lobby }} user={owner} goHome={vi.fn()} />),
    );
    expect(button()?.disabled).toBe(true);
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Удалить из лобби — Друг"]')?.click(),
    );
    expect(button()?.disabled).toBe(false);
    await act(async () => button()?.click());
    expect(start).toHaveBeenCalledExactlyOnceWith(lobby.id, {});
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it.each([
  { mode: 'places', label: 'Радиус', key: 'radius', value: 1000, preset: '500' },
  { mode: 'places', label: 'Кухня', key: 'cuisine', value: 'thai', preset: 'italian' },
  { mode: 'cinema', label: 'Жанр', key: 'genre', value: 'детектив', preset: 'драма' },
] as const)(
  'shows and preserves a saved filter outside the preset list ($key)',
  async ({ mode, label, key, value, preset }) => {
    const room: Room = {
      ...initialRoom,
      mode,
      filters: { ...initialRoom.filters, [key]: value },
    };
    vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
    const title = 'Обновлённое название';
    const update = vi.spyOn(gameRooms, 'update').mockResolvedValue({ room: { ...room, title } });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);

    try {
      await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
      const settings = Array.from(container.querySelectorAll('button')).find(
        ({ textContent }) => textContent?.trim() === 'Настройки',
      );
      await act(async () => settings?.click());
      const filter = Array.from(container.querySelectorAll('select')).find((select) =>
        select.closest('label')?.textContent?.startsWith(label),
      )!;
      expect(filter.value).toBe(String(value));
      for (const selection of [preset, String(value)]) {
        await act(async () => {
          filter.value = selection;
          filter.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(filter.value).toBe(selection);
      }
      const field = container.querySelector<HTMLInputElement>('dialog input')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, title);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () =>
        container
          .querySelector('dialog form')
          ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
      );
      expect(update).toHaveBeenCalledExactlyOnceWith(room.id, title, room.filters);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.restoreAllMocks();
    }
  },
);

it.each(['connected', 'revoked', 'navigated'])(
  'uses a confirmed leave response only for the room still on screen (%s)',
  async (scenario) => {
    const removal = deferred<undefined>();
    const guest = { ...owner, id: 'guest' };
    const room = { ...initialRoom, participants: [{ ...guest, status: 'waiting' as const }] };
    const socket = { close: vi.fn() } as unknown as WebSocket;
    vi.spyOn(gameRooms, 'connect')
      .mockReturnValueOnce(socket)
      .mockImplementation(() => ({ close: vi.fn() }) as unknown as WebSocket);
    const remove = vi.spyOn(gameRooms, 'removeParticipant').mockReturnValue(removal.promise);
    const goHome = vi.fn();
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<RoomPage key={room.id} initial={{ room }} user={guest} goHome={goHome} />),
      );
      const leave = Array.from(container.querySelectorAll('button')).find(
        ({ textContent }) => textContent?.trim() === 'Покинуть комнату',
      );
      await act(async () => leave?.click());
      expect(remove).toHaveBeenCalledExactlyOnceWith(room.id, guest.id);
      if (scenario === 'navigated') {
        const next = { ...room, id: 'second-room', title: 'Другая комната' };
        await act(async () =>
          root.render(<RoomPage key={next.id} initial={{ room: next }} user={guest} goHome={goHome} />),
        );
      }
      if (scenario === 'revoked') {
        await act(async () => socket.onclose?.call(socket, new CloseEvent('close', { code: 4404 })));
        expect(container.querySelector('h1')?.textContent).toBe('Комната больше недоступна');
        expect(container.querySelector('.participants')).toBeNull();
      }
      await act(async () => removal.resolve(undefined));
      expect(goHome).toHaveBeenCalledTimes(scenario === 'navigated' ? 0 : 1);
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it.each(['sync', 'remove before sync'] as const)(
  'shows a confirmed option without waiting for the server list (%s)',
  async (scenario) => {
    const room = {
      ...initialRoom,
      id: 'confirmed-game-option',
      participants: [{ ...owner, status: 'ready' as const }],
    };
    const draft = { title: 'Добавленный вариант', description: '' };
    const stored = { ...first, ...draft, id: 'saved-option', participant_owner_id: owner.id };
    const synced = { ...room, revision: 2, custom_options: [{ ...stored, title: 'Вариант с сервера' }] };
    vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
    const write = vi.spyOn(gameRooms, 'addOption').mockResolvedValue({ id: stored.id });
    const read = vi
      .spyOn(gameRooms, 'get')
      .mockResolvedValueOnce({ room })
      .mockResolvedValueOnce({ room: synced });
    const remove = vi.spyOn(gameRooms, 'removeOption').mockResolvedValue(undefined);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const button = (label: string) =>
      [...container.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
    try {
      await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
      await act(async () => button('Добавить')?.click());
      await act(async () => {
        const input = container.querySelector<HTMLInputElement>('dialog input')!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          input,
          draft.title,
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => button('Добавить в колоду')?.click());
      expect(write).toHaveBeenCalledExactlyOnceWith(room.id, draft);
      expect(read).toHaveBeenCalledOnce();
      expect(container.querySelector('.options-panel li')?.textContent).toContain(draft.title);

      if (scenario === 'remove before sync') {
        await act(async () =>
          container.querySelector<HTMLButtonElement>(`[aria-label="Удалить ${draft.title}"]`)?.click(),
        );
        expect(remove).toHaveBeenCalledExactlyOnceWith(room.id, stored.id);
        expect(container.querySelector('.options-panel li')).toBeNull();
      } else {
        await act(async () => button('Обновить комнату')?.click());
        expect(container.querySelectorAll('.options-panel li')).toHaveLength(1);
        expect(container.querySelector('.options-panel li')?.textContent).toContain('Вариант с сервера');
      }
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.restoreAllMocks();
    }
  },
);

it.each([false, true])(
  'verifies a lost game option write through the shared room reader (limited: %s)',
  async (limited) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const room = { ...initialRoom, id: `game-option-retry-${limited}` };
    const saved = { ...room, revision: 2, custom_options: [first] };
    vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
    const read = vi.spyOn(gameRooms, 'get');
    if (limited)
      read.mockRejectedValueOnce(new ApiError(429, 'Повторите позже.', performance.now() + 30_000));
    else read.mockResolvedValueOnce({ room });
    read.mockResolvedValue({ room: saved });
    const write = vi.spyOn(gameRooms, 'addOption').mockRejectedValue(new Error('Связь потеряна.'));
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const buttons = () => [...container.querySelectorAll('button')];
    const verify = () =>
      buttons().find(({ textContent }) => textContent?.trim() === 'Проверить сохранение');
    try {
      await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
      if (limited) await act(async () => document.dispatchEvent(new Event('visibilitychange')));
      await act(async () =>
        buttons()
          .find(({ textContent }) => textContent?.trim() === 'Добавить')
          ?.click(),
      );
      await act(async () => {
        const input = container.querySelector<HTMLInputElement>('dialog input')!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          input,
          first.title,
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () =>
        buttons()
          .find(({ textContent }) => textContent?.trim() === 'Добавить в колоду')
          ?.click(),
      );
      expect(read).toHaveBeenCalledOnce();
      expect(container.querySelector('dialog [role="alert"]')?.textContent).toContain(
        limited ? 'Не удалось проверить список' : 'Варианта пока нет в списке',
      );
      if (limited) {
        await act(async () => vi.advanceTimersByTimeAsync(29_999));
        await act(async () => verify()?.click());
        expect(read).toHaveBeenCalledOnce();
        await act(async () => vi.advanceTimersByTimeAsync(1));
      }
      await act(async () => verify()?.click());
      expect(container.querySelector('dialog [role="alert"]')?.textContent).toContain(
        'В списке есть такой же вариант.',
      );
      expect(container.querySelector('[aria-label="Удалить Вариант"]')).not.toBeNull();
      expect(read).toHaveBeenCalledTimes(2);
      expect(write).toHaveBeenCalledExactlyOnceWith(room.id, { title: first.title, description: '' });
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it.each([true, false])(
  'checks access after action 403 and hides the room only if the read denies it (%s)',
  async (denied) => {
    const guest = { ...owner, id: 'guest' };
    const room = {
      ...initialRoom,
      participants: [{ ...guest, status: 'waiting' as const }],
    };
    vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
    const ready = vi
      .spyOn(gameRooms, 'ready')
      .mockRejectedValue(new ApiError(403, 'Действие недоступно.'));
    const read = vi.spyOn(gameRooms, 'get').mockRejectedValueOnce(new ApiError(503, 'Ошибка проверки.'));
    if (denied) read.mockRejectedValueOnce(new ApiError(403, 'Нет доступа.'));
    else read.mockResolvedValueOnce({ room });
    const onUnavailable = vi.fn();
    const container = document.createElement('div');
    const root = createRoot(container);
    const readyButton = () =>
      Array.from(container.querySelectorAll('button')).find(
        ({ textContent }) => textContent?.trim() === 'Я готов',
      );

    try {
      await act(async () =>
        root.render(
          <RoomPage initial={{ room }} user={guest} goHome={vi.fn()} onUnavailable={onUnavailable} />,
        ),
      );
      expect(readyButton()).toBeDefined();
      await act(async () => readyButton()?.click());
      expect(ready).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledOnce();
      expect(readyButton()).toBeUndefined();
      expect(container.querySelector('.resource-error [role="alert"]')?.textContent).toContain(
        'Ошибка проверки.',
      );
      await act(async () =>
        container.querySelector<HTMLButtonElement>('.resource-error button')?.click(),
      );
      expect(read).toHaveBeenCalledTimes(2);
      if (denied) {
        expect(container.querySelector('h1')?.textContent).toBe('Комната больше недоступна');
        expect(container.querySelector('.participants')).toBeNull();
        expect(onUnavailable).toHaveBeenCalledExactlyOnceWith(room.id);
      } else {
        expect(readyButton()?.disabled).toBe(false);
        expect(onUnavailable).not.toHaveBeenCalled();
      }
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it('keeps edited settings and sends the latest untouched values from a concurrent room snapshot', async () => {
  const room: Room = {
    ...initialRoom,
    mode: 'places',
    filters: { ...initialRoom.filters, cuisine: 'italian' },
  };
  const latest = {
    ...room,
    title: 'Новое название',
    revision: 2,
    filters: { ...room.filters, cuisine: 'japanese', radius: 3000 },
  };
  const socket = { close: vi.fn() } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  const update = vi.spyOn(gameRooms, 'update').mockResolvedValue({ room: latest });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const button = (text: string) =>
    Array.from(container.querySelectorAll('button')).find(
      ({ textContent }) => textContent?.trim() === text,
    );

  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    await act(async () => button('Настройки')?.click());
    const radius = container.querySelectorAll<HTMLSelectElement>('dialog select')[1];
    await act(async () => {
      radius.value = '5000';
      radius.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () =>
      socket.onmessage?.call(socket, new MessageEvent('message', { data: JSON.stringify(latest) })),
    );
    await act(async () => button('Сохранить настройки')?.click());
    expect(update).toHaveBeenCalledExactlyOnceWith(room.id, latest.title, {
      ...latest.filters,
      radius: 5000,
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  }
});

it('keeps a confirmed deletion after a failed reload and retries only the read', async () => {
  const room = { ...initialRoom, custom_options: [first] };
  const socket = { close: vi.fn() } as unknown as WebSocket;
  vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
  const remove = vi.spyOn(gameRooms, 'removeOption').mockResolvedValue(undefined);
  const read = vi
    .spyOn(gameRooms, 'get')
    .mockRejectedValueOnce(new ApiError(503, 'Сервис временно недоступен.'))
    .mockResolvedValueOnce({ room: { ...room, revision: 3, custom_options: [] } });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<RoomPage initial={{ room }} user={owner} goHome={vi.fn()} />));
    const removeButton = () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Удалить Вариант"]');
    await act(async () => removeButton()?.click());
    expect(remove).toHaveBeenCalledExactlyOnceWith(room.id, first.id);
    expect(removeButton()).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Не удалось обновить комнату.',
    );

    await act(async () => {
      socket.onmessage?.call(
        socket,
        new MessageEvent('message', { data: JSON.stringify({ ...room, revision: 2 }) }),
      );
    });
    expect(removeButton()).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('.resource-error button')?.click());
    expect(read).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(removeButton()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it.each([
  { button: 'Настройки', label: 'Настройки комнаты' },
  { button: 'Поделиться', label: 'Ссылка приглашения' },
])(
  'closes the $label dialog when the reconnect read confirms that access has ended',
  async ({ button, label }) => {
    const socket = { close: vi.fn() } as unknown as WebSocket;
    vi.spyOn(gameRooms, 'connect').mockReturnValue(socket);
    vi.spyOn(gameRooms, 'get').mockRejectedValue(new ApiError(403, 'Нет доступа'));
    vi.spyOn(vk, 'shareInvite').mockRejectedValue(new Error('Отправка недоступна'));
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<RoomPage initial={{ room: initialRoom }} user={owner} goHome={vi.fn()} />),
      );
      const openingButton = Array.from(container.querySelectorAll('button')).find(
        ({ textContent }) => textContent?.trim() === button,
      );
      await act(async () => openingButton?.click());
      const dialog = container.querySelector('dialog');
      expect(dialog?.open).toBe(true);
      expect(dialog?.getAttribute('aria-label')).toBe(label);

      await act(async () => {
        socket.onclose?.call(socket, new CloseEvent('close', { code: 1001 }));
      });
      expect(container.querySelector('dialog')).toBeNull();
      expect(container.querySelector('.invite-content')).toBeNull();
      expect(container.querySelector('h1')?.textContent).toBe('Комната больше недоступна');
      expect(container.querySelector('.participants')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.restoreAllMocks();
    }
  },
);

it('discards coordinates acquired after the room screen unmounts', async () => {
  const location = deferred<{ latitude: number; longitude: number }>();
  const readCoordinates = vi.spyOn(vk, 'coordinates').mockReturnValue(location.promise);
  vi.spyOn(gameRooms, 'connect').mockReturnValue({ close: vi.fn() } as unknown as WebSocket);
  const start = vi.spyOn(gameRooms, 'start');
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <RoomPage
          initial={{
            room: { ...initialRoom, mode: 'places', participants: [{ ...owner, status: 'ready' }] },
          }}
          user={owner}
          goHome={vi.fn()}
        />,
      ),
    );
    const findPlaces = Array.from(container.querySelectorAll('button')).find(
      ({ textContent }) => textContent?.trim() === 'Найти места рядом',
    );
    await act(async () => findPlaces?.click());
    expect(readCoordinates).toHaveBeenCalledTimes(1);
    await act(async () => {
      root.render(null);
    });
    expect(readCoordinates.mock.calls[0]?.[0]?.aborted).toBe(true);
    await act(async () => location.resolve({ latitude: 55, longitude: 37 }));
    expect(start).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});
