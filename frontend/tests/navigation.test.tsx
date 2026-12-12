import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ApiError } from '../src/api';
import { App } from '../src/App';
import { roomsApi, type OpenRoom } from '../src/rooms';
import type { StandardRoomSnapshot } from '../src/standardRooms';
import { deferred } from './deferred';

vi.mock('../src/auth', () => ({
  authMode: 'local',
  signIn: async () => ({ id: 'guest', name: 'Участник', username: 'guest', avatar: null }),
}));

vi.mock('../src/rooms', () => ({
  gameRoomsEnabled: false,
  roomsApi: { list: vi.fn(async () => ({ rooms: [] })), join: vi.fn(), get: vi.fn() },
}));

vi.mock('../src/StandardRoomPage', () => ({
  default: ({ initial }: { initial: StandardRoomSnapshot }) => {
    if (initial.data.title === 'Комната ERR23456') throw new Error('Сбой экрана комнаты');
    return (
      <>
        <h1 tabIndex={-1}>{initial.data.title}</h1>
        <output>{initial.clock?.time}</output>
      </>
    );
  },
}));

function room(code: string): Extract<OpenRoom, { kind: 'standard' }> {
  return {
    kind: 'standard',
    room: {
      id: code,
      owner_id: 'host',
      title: `Комната ${code}`,
      status: 'open',
      invite_code: code,
      created_at: '2026-12-01T10:00:00Z',
    },
  };
}

it.each([undefined, 20])(
  'uses the newest server clock when opening a room (room sample: %s)',
  async (sampleTime) => {
    const entry = room('ABC23456');
    const clock = { time: 10, receivedAt: 1 };
    vi.mocked(roomsApi.list).mockResolvedValueOnce({
      clock,
      rooms: [
        {
          ...entry.room,
          mode: null,
          status: 'lobby',
          finished_at: null,
          participant_count: null,
          winner: null,
          reason: null,
        },
      ],
    });
    vi.mocked(roomsApi.get).mockResolvedValueOnce({
      ...entry,
      clock: sampleTime === undefined ? undefined : { time: sampleTime, receivedAt: 2 },
    });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      await act(async () => root.render(<App />));
      await act(async () => container.querySelector<HTMLButtonElement>('.active-room')?.click());
      expect(container.querySelector('h1')?.textContent).toBe(entry.room.title);
      expect(container.querySelector('output')?.textContent).toBe(String(sampleTime ?? clock.time));
    } finally {
      await act(async () => root.unmount());
      container.remove();
      history.replaceState(null, '', '/');
    }
  },
);

it('opens the latest invitation and ignores an earlier join that finishes later', async () => {
  const join = vi.mocked(roomsApi.join);
  let settleFirst: (value: OpenRoom) => void = () => {};
  join.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        settleFirst = resolve;
      }),
  );
  join.mockResolvedValueOnce(room('DEF23456'));
  history.replaceState(null, '', '/#room=ABC23456');

  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(join).toHaveBeenCalledWith('ABC23456', expect.any(AbortSignal));

    await act(async () => {
      history.replaceState(null, '', '/#room=DEF23456');
      window.dispatchEvent(new Event('hashchange'));
    });
    expect(join.mock.calls[0][1]?.aborted).toBe(true);
    expect(container.querySelector('h1')?.textContent).toBe('Комната DEF23456');
    expect(document.activeElement).toBe(container.querySelector('h1'));

    await act(async () => settleFirst(room('ABC23456')));
    expect(container.querySelector('h1')?.textContent).toBe('Комната DEF23456');
    expect(location.hash).toBe('#room=DEF23456');

    await act(async () => {
      history.replaceState(null, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(container.querySelector('h1')?.textContent).toBe('Спланируем вечер?');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    history.replaceState(null, '', '/');
  }
});

it('rechecks the original invitation when returning from another failed invite', async () => {
  const first = room('VBC23456');
  const join = vi.mocked(roomsApi.join);
  join.mockClear();
  join
    .mockResolvedValueOnce(first)
    .mockRejectedValueOnce(new ApiError(404, 'Другая комната не найдена.'))
    .mockRejectedValueOnce(new ApiError(403, 'Доступ к первой комнате отозван.'));
  history.replaceState(null, '', '/#room=' + first.room.invite_code);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(container.querySelector('h1')?.textContent).toBe(first.room.title);
    await act(async () => {
      history.pushState(null, '', '/#room=QWE23456');
      window.dispatchEvent(new Event('hashchange'));
    });
    expect(container.querySelector('dialog [role="alert"]')?.textContent).toBe(
      'Другая комната не найдена.',
    );
    await act(async () => {
      history.replaceState(null, '', '/#room=' + first.room.invite_code);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(join.mock.calls.map(([code]) => code)).toEqual([
      first.room.invite_code,
      'QWE23456',
      first.room.invite_code,
    ]);
    expect(container.querySelector('dialog [role="alert"]')?.textContent).toBe(
      'Доступ к первой комнате отозван.',
    );
    expect(container.querySelector('h1')?.textContent).toBe('Спланируем вечер?');
  } finally {
    await act(async () => root.unmount());
    join.mockReset();
    container.remove();
    history.replaceState(null, '', '/');
  }
});

it('preserves application navigation when the room screen fails', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.mocked(roomsApi.join).mockResolvedValueOnce(room('ERR23456'));
  history.replaceState(null, '', '/#room=ERR23456');
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(container.querySelector('h2')?.textContent).toBe('Не удалось открыть комнату');
    expect(container.querySelector('nav')).not.toBeNull();

    await act(async () => container.querySelector<HTMLButtonElement>('main .empty .primary')?.click());
    expect(container.querySelector('h1')?.textContent).toBe('Спланируем вечер?');
    expect(location.hash).toBe('');
  } finally {
    await act(async () => root.unmount());
    history.replaceState(null, '', '/');
    container.remove();
    consoleError.mockRestore();
  }
});

it.each(['back to home', 'profile tab'])('places focus after leaving a room via %s', async (exit) => {
  vi.mocked(roomsApi.join).mockResolvedValueOnce(room('ABC23456'));
  history.replaceState(null, '', '/#room=ABC23456');
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const heading = () => container.querySelector('main h1');
    expect(document.activeElement).toBe(heading());
    const profile = [...container.querySelectorAll<HTMLButtonElement>('nav button')].find(
      (button) => button.textContent?.trim() === 'Профиль',
    )!;
    const back = container.querySelector<HTMLButtonElement>('.back-button')!;
    const control = exit === 'back to home' ? back : profile;
    control.focus();
    await act(async () => control.click());
    expect(heading()?.textContent).toBe(exit === 'back to home' ? 'Спланируем вечер?' : 'Профиль');
    expect(document.activeElement).toBe(exit === 'back to home' ? heading() : profile);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    history.replaceState(null, '', '/');
  }
});

it('dismisses the error from a failed invitation when browser Back returns home', async () => {
  vi.mocked(roomsApi.join).mockRejectedValueOnce(new ApiError(404, 'Приглашение больше недоступно.'));
  history.replaceState(null, '', '/#room=ABC23456');
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(container.querySelector('dialog [role="alert"]')?.textContent).toBe(
      'Приглашение больше недоступно.',
    );
    await act(async () => {
      history.replaceState(null, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(container.querySelector('h1')?.textContent).toBe('Спланируем вечер?');
    expect(container.querySelector('dialog')).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    history.replaceState(null, '', '/');
  }
});

it('replaces a failed invitation in browser history when the user corrects its code', async () => {
  const corrected = room('NEW23456');
  const join = vi.mocked(roomsApi.join);
  join.mockRejectedValueOnce(new ApiError(404, 'Комната не найдена.')).mockResolvedValueOnce(corrected);
  history.replaceState(null, '', '/?view=desktop#room=BAD23456');
  const historyLength = history.length;
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(container.querySelector('dialog [role="alert"]')?.textContent).toBe('Комната не найдена.');
    const field = container.querySelector<HTMLInputElement>('dialog input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, 'new23456');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => container.querySelector<HTMLFormElement>('dialog form')?.requestSubmit());
    expect(container.querySelector('main h1')?.textContent).toBe(corrected.room.title);
    expect(location.hash).toBe('#room=NEW23456');
    expect(location.search).toBe('?view=desktop');
    expect(history.length).toBe(historyLength);

    await act(async () => container.querySelector<HTMLButtonElement>('.back-button')?.click());
    expect(container.querySelector('main h1')?.textContent).toBe('Спланируем вечер?');
    expect(container.querySelector('dialog')).toBeNull();
    expect(location.hash).toBe('');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    history.replaceState(null, '', '/');
  }
});

it.each(['home', 'invitation'] as const)(
  'honors the join Retry-After across codes and screens (%s)',
  async (source) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const join = vi.mocked(roomsApi.join);
    const accepted = room('NEW23456');
    join.mockReset();
    join
      .mockRejectedValueOnce(new ApiError(429, 'Повторите вход позже.', 30_000))
      .mockResolvedValue(accepted);
    history.replaceState(null, '', source === 'invitation' ? '/#room=ABC23456' : '/');
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const form = () =>
      (container.querySelector<HTMLFormElement>('dialog .join-form') ??
        container.querySelector<HTMLFormElement>('.inline-join'))!;
    const field = () => form().querySelector('input')!;
    const button = () => form().querySelector('button')!;
    function enter(value: string) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field(), value);
      field().dispatchEvent(new Event('input', { bubbles: true }));
    }
    const press = () => form().requestSubmit();
    try {
      await act(async () => root.render(<App />));
      if (source === 'home') {
        await act(async () => enter('ABC23456'));
        await act(async () => press());
      }
      expect(join).toHaveBeenCalledExactlyOnceWith('ABC23456', expect.any(AbortSignal));
      expect(form().querySelector('[role="alert"]')?.textContent).toBe('Повторите вход позже.');
      expect(button().getAttribute('aria-disabled')).toBe('true');
      if (source === 'home') {
        await act(async () =>
          [...container.querySelectorAll<HTMLButtonElement>('nav button')]
            .find(({ textContent }) => textContent?.trim() === 'История')
            ?.click(),
        );
        await act(async () => container.querySelector<HTMLButtonElement>('.join-button')?.click());
      } else {
        await act(async () => {
          history.replaceState(null, '', '/#room=NEXT2345');
          window.dispatchEvent(new Event('hashchange'));
        });
        expect(field().value).toBe('NEXT2345');
      }
      expect(field().readOnly).toBe(false);
      await act(async () => enter('new23456'));
      await act(async () => press());
      await act(async () => vi.advanceTimersByTimeAsync(29_999));
      expect(button().getAttribute('aria-disabled')).toBe('true');
      expect(join).toHaveBeenCalledOnce();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(button().getAttribute('aria-disabled')).toBeNull();
      expect(join).toHaveBeenCalledOnce();
      await act(async () => press());
      expect(join).toHaveBeenNthCalledWith(2, accepted.room.invite_code, expect.any(AbortSignal));
      expect(container.querySelector('h1')?.textContent).toBe(accepted.room.title);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      history.replaceState(null, '', '/');
      join.mockReset();
      vi.useRealTimers();
    }
  },
);

it('revalidates the room list when opening History from Home', async () => {
  const list = vi.mocked(roomsApi.list);
  list.mockClear();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(list).toHaveBeenCalledTimes(1);
    const historyTab = Array.from(container.querySelectorAll<HTMLButtonElement>('nav button')).find(
      ({ textContent }) => textContent?.trim() === 'История',
    );
    await act(async () => historyTab?.click());
    expect(container.querySelector('h1')?.textContent).toBe('История');
    expect(list).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('shows that History is opening a room and blocks other rows until the request finishes', async () => {
  const first = room('HST23456');
  const other = room('OTH23456');
  const entries = [first, other].map(({ room }) => ({
    ...room,
    mode: null,
    status: 'finished' as const,
    finished_at: null,
    participant_count: null,
    winner: null,
    reason: null,
  }));
  const pending = deferred<OpenRoom>();
  const get = vi.mocked(roomsApi.get);
  const list = vi.mocked(roomsApi.list);
  get.mockClear();
  get.mockReturnValueOnce(pending.promise);
  list.mockResolvedValueOnce({ rooms: entries }).mockResolvedValueOnce({ rooms: entries });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const rows = () => container.querySelectorAll<HTMLButtonElement>('.history-row');
  try {
    await act(async () => root.render(<App />));
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>('nav button')]
        .find((button) => button.textContent?.trim() === 'История')
        ?.click(),
    );
    expect(rows()).toHaveLength(2);
    rows()[0].focus();
    await act(async () => rows()[0].click());
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Открываем комнату…');
    expect(rows()[1].getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(rows()[0]);
    await act(async () => rows()[1].click());
    expect(get).toHaveBeenCalledExactlyOnceWith(first.room.id, expect.any(AbortSignal));
    await act(async () => pending.resolve(first));
    expect(container.querySelector('main h1')?.textContent).toBe(first.room.title);
    expect(document.activeElement).toBe(container.querySelector('main h1'));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    history.replaceState(null, '', '/');
  }
});

it.each(['История', 'Профиль'])('honors Retry-After when returning to Home from %s', async (section) => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const list = vi.mocked(roomsApi.list);
  list.mockClear();
  list
    .mockResolvedValueOnce({ rooms: [] })
    .mockRejectedValueOnce(new ApiError(429, 'Повторите через 30 секунд.', 30_000))
    .mockResolvedValueOnce({ rooms: [] });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const navigate = (title: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('nav button')]
      .find((button) => button.textContent?.trim() === title)
      ?.click();
  try {
    await act(async () => root.render(<App />));
    await act(async () => navigate('История'));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Повторите через 30 секунд.');
    if (section === 'Профиль') await act(async () => navigate(section));
    await act(async () => navigate('Главная'));
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(list).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(list).toHaveBeenCalledTimes(3);
    expect(container.textContent).toContain('Активных комнат пока нет.');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
  }
});

it('queues the history refresh behind the current list read instead of aborting it', async () => {
  const list = vi.mocked(roomsApi.list);
  const first = deferred<{ rooms: [] }>();
  list.mockClear();
  list.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ rooms: [] });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>('nav button')]
        .find((button) => button.textContent?.trim() === 'История')
        ?.click(),
    );
    expect(list).toHaveBeenCalledOnce();
    expect(list.mock.calls[0][0]?.aborted).toBe(false);
    await act(async () => first.resolve({ rooms: [] }));
    expect(list).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('revalidates the active list when returning from History to Home', async () => {
  const { room: entry } = room('CDE23456');
  const open = {
    ...entry,
    mode: null,
    status: 'lobby' as const,
    finished_at: null,
    participant_count: null,
    winner: null,
    reason: null,
  };
  const list = vi.mocked(roomsApi.list);
  list.mockClear();
  list
    .mockResolvedValueOnce({ rooms: [open] })
    .mockResolvedValueOnce({ rooms: [open] })
    .mockResolvedValueOnce({ rooms: [{ ...open, status: 'finished' }] });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const navigation = (title: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('nav button')].find(
      (button) => button.textContent?.trim() === title,
    );
  try {
    await act(async () => root.render(<App />));
    expect(container.querySelector('.active-room')?.textContent).toContain(entry.title);
    await act(async () => navigation('История')?.click());
    expect(list).toHaveBeenCalledTimes(2);
    await act(async () => navigation('Главная')?.click());
    expect(list).toHaveBeenCalledTimes(3);
    expect(container.querySelector('.active-room')).toBeNull();
    expect(container.textContent).toContain('Активных комнат пока нет.');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('drops an inaccessible room from Home when opening it fails and the list cannot update', async () => {
  const entry = room('ABC23456').room;
  const list = vi.mocked(roomsApi.list);
  list
    .mockResolvedValueOnce({
      rooms: [
        {
          ...entry,
          mode: null,
          status: 'lobby',
          finished_at: null,
          participant_count: null,
          winner: null,
          reason: null,
        },
      ],
    })
    .mockRejectedValueOnce(new ApiError(503, 'Список недоступен.'));
  vi.mocked(roomsApi.get).mockRejectedValueOnce(new ApiError(404, 'Комната не найдена.'));
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(container.querySelector('.active-room')?.textContent).toContain(entry.title);
    await act(async () => container.querySelector<HTMLButtonElement>('.active-room')?.click());
    expect(container.querySelector('.active-room')).toBeNull();
    expect(container.textContent).toContain('Список недоступен.');
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Комната не найдена.');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
