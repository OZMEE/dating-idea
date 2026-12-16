import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ApiError } from '../src/api';
import { Wishlist } from '../src/Library';
import { profileApi } from '../src/profileApi';
import { useWishlist } from '../src/useWishlist';
import { deferred } from './deferred';

type GameWish = Awaited<ReturnType<typeof profileApi.markWatched>>;

const sampleWish: GameWish = {
  card: {
    id: 'release',
    title: 'Премьера',
    kind: 'cinema',
    image: null,
    description: '',
    tags: [],
    meta: '',
  },
  watched: false,
  created_at: '2026-12-01T22:00:00Z',
};

function WishlistScreen({ active }: { active: boolean }) {
  const { data, toggle, saveError, error, saving, refreshing, reload } = useWishlist(active);
  return (
    active &&
    data && (
      <>
        <button onClick={reload}>Обновить список</button>
        {error && <output>{error.message}</output>}
        <Wishlist
          items={data}
          onToggle={toggle}
          error={saveError}
          saving={saving}
          refreshing={refreshing}
        />
      </>
    )
  );
}

it('waits for the new wishlist state before toggling a cached item on tab return', async () => {
  const result = deferred<GameWish[]>();
  vi.spyOn(profileApi, 'wishlist')
    .mockResolvedValueOnce([sampleWish])
    .mockReturnValueOnce(result.promise)
    .mockResolvedValue([sampleWish]);
  const write = vi.spyOn(profileApi, 'markWatched').mockResolvedValue(sampleWish);
  const container = document.createElement('div');
  const root = createRoot(container);
  const toggle = () => container.querySelector<HTMLButtonElement>('.wish-actions button')!;
  try {
    await act(async () => root.render(<WishlistScreen active />));
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    await act(async () => root.render(<WishlistScreen active={false} />));
    await act(async () => root.render(<WishlistScreen active />));
    expect(toggle().getAttribute('aria-disabled')).toBe('true');
    await act(async () => toggle().click());
    expect(write).not.toHaveBeenCalled();
    await act(async () => result.resolve([{ ...sampleWish, watched: true }]));
    expect(toggle().getAttribute('aria-disabled')).toBe('false');
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    await act(async () => toggle().click());
    expect(write).toHaveBeenCalledExactlyOnceWith(sampleWish.card.id, false);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it.each(['save', 'verification'] as const)(
  'respects the wishlist Retry-After from %s across tabs',
  async (source) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const limit = new ApiError(source === 'save' ? 503 : 429, 'Пауза 30 секунд.', 30_000);
    const read = vi.spyOn(profileApi, 'wishlist').mockResolvedValueOnce([sampleWish]);
    if (source === 'verification') read.mockRejectedValueOnce(limit);
    read.mockResolvedValue([{ ...sampleWish, watched: true }]);
    const write = vi
      .spyOn(profileApi, 'markWatched')
      .mockRejectedValue(source === 'save' ? limit : new Error('Ответ потерян.'));
    const container = document.createElement('div');
    const root = createRoot(container);
    const toggle = () => container.querySelector<HTMLButtonElement>('.wish-actions button')!;
    try {
      await act(async () => root.render(<WishlistScreen active />));
      await act(async () => toggle().click());
      const readsBeforePause = source === 'save' ? 1 : 2;
      expect(read).toHaveBeenCalledTimes(readsBeforePause);
      await act(async () => root.render(<WishlistScreen active={false} />));
      await act(async () => root.render(<WishlistScreen active />));
      await act(async () => container.querySelector('button')?.click());
      await act(async () => vi.advanceTimersByTimeAsync(29_999));
      expect(read).toHaveBeenCalledTimes(readsBeforePause);
      expect(toggle().getAttribute('aria-disabled')).toBe('true');
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(read).toHaveBeenCalledTimes(readsBeforePause + 1);
      expect(toggle().getAttribute('aria-pressed')).toBe('true');
      expect(toggle().getAttribute('aria-disabled')).toBe('false');
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(write).toHaveBeenCalledOnce();
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it('does not send another mark change while a rejected save is rate limited', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const updated = { ...sampleWish, watched: true };
  const read = vi
    .spyOn(profileApi, 'wishlist')
    .mockResolvedValueOnce([sampleWish])
    .mockResolvedValue([updated]);
  const write = vi
    .spyOn(profileApi, 'markWatched')
    .mockRejectedValueOnce(new ApiError(429, 'Пауза 30 секунд.', 30_000))
    .mockResolvedValueOnce(updated);
  const container = document.createElement('div');
  const root = createRoot(container);
  const click = () => container.querySelector<HTMLButtonElement>('.wish-actions button')?.click();
  try {
    await act(async () => root.render(<WishlistScreen active />));
    await act(async () => click());
    await act(async () => click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Пауза 30 секунд.');
    expect(write).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    await act(async () => click());
    expect(write).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.wish-actions button')?.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each([true, false])(
  'checks the wishlist when a stale item returns 404 (removed: %s)',
  async (removed) => {
    const wish: GameWish = {
      card: {
        id: 'a',
        title: 'Фильм',
        description: '',
        kind: 'cinema',
        image: null,
        tags: [],
        meta: '',
      },
      watched: false,
      created_at: '2026-12-01T22:00:00Z',
    };
    const result = deferred<GameWish[]>();
    const read = vi
      .spyOn(profileApi, 'wishlist')
      .mockResolvedValueOnce([wish])
      .mockReturnValueOnce(result.promise);
    const write = vi
      .spyOn(profileApi, 'markWatched')
      .mockRejectedValue(new ApiError(404, 'Карточка недоступна.'));

    function Workspace() {
      const { data, refreshing, saving, toggle, saveError } = useWishlist(true);
      return (
        data && (
          <Wishlist
            items={data}
            refreshing={refreshing}
            saving={saving}
            error={saveError}
            onToggle={toggle}
          />
        )
      );
    }

    const container = document.createElement('div');
    const root = createRoot(container);
    const toggle = () => container.querySelector<HTMLButtonElement>('.wish-actions button');
    try {
      await act(async () => root.render(<Workspace />));
      await act(async () => toggle()?.click());
      expect(read).toHaveBeenCalledTimes(2);
      expect(toggle()?.getAttribute('aria-disabled')).toBe('true');
      await act(async () => toggle()?.click());
      expect(write).toHaveBeenCalledExactlyOnceWith(wish.card.id, true);
      await act(async () => result.resolve(removed ? [] : [wish]));
      if (removed) {
        expect(toggle()).toBeNull();
        expect(container.textContent).toContain('Вишлист пока пуст');
        expect(container.querySelector('[role="alert"]')).toBeNull();
      } else {
        expect(toggle()?.getAttribute('aria-disabled')).toBe('false');
        expect(container.querySelector('[role="alert"]')?.textContent).toBe('Карточка недоступна.');
      }
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);

it.each([true, false])('checks the watched status after a lost response (saved: %s)', async (saved) => {
  const wish: GameWish = {
    card: {
      id: 'target',
      title: 'Фильм',
      description: '',
      kind: 'cinema',
      image: null,
      tags: [],
      meta: '',
    },
    watched: false,
    created_at: '2026-12-01T22:00:00Z',
  };
  const check = deferred<GameWish[]>();
  const read = vi
    .spyOn(profileApi, 'wishlist')
    .mockResolvedValueOnce([wish])
    .mockReturnValueOnce(check.promise);
  const write = vi.spyOn(profileApi, 'markWatched').mockRejectedValue(new Error('Ответ потерян.'));
  function Probe() {
    const { data, toggle, saveError, saving } = useWishlist(true);
    return (
      data && (
        <>
          <button disabled={saving} onClick={() => void toggle(data[0])}>
            {data[0].watched ? 'Готово' : 'Посмотрено'}
          </button>
          <output>{saveError}</output>
        </>
      )
    );
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  const button = () => container.querySelector<HTMLButtonElement>('button')!;
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => button().click());
    expect(read).toHaveBeenCalledTimes(2);
    expect(button().disabled).toBe(true);
    await act(async () => check.resolve([{ ...wish, watched: saved }]));
    expect(button().disabled).toBe(false);
    expect(button().textContent).toBe(saved ? 'Готово' : 'Посмотрено');
    expect(container.querySelector('output')?.textContent).toBe(saved ? '' : 'Ответ потерян.');
    expect(write).toHaveBeenCalledExactlyOnceWith(wish.card.id, true);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it('allows retrying the verification read while keeping edits locked after a failed check', async () => {
  const wish: GameWish = {
    card: {
      id: 'pending',
      title: 'Фильм',
      description: '',
      kind: 'cinema',
      image: null,
      tags: [],
      meta: '',
    },
    watched: false,
    created_at: '2026-12-01T22:00:00Z',
  };
  const read = vi
    .spyOn(profileApi, 'wishlist')
    .mockResolvedValueOnce([wish])
    .mockRejectedValueOnce(new ApiError(503, 'Сбой сверки'))
    .mockResolvedValueOnce([{ ...wish, watched: true }])
    .mockResolvedValueOnce([wish]);
  const write = vi
    .spyOn(profileApi, 'markWatched')
    .mockRejectedValueOnce(new Error('Ответ потерян'))
    .mockResolvedValueOnce(wish);
  function Screen() {
    const { data, toggle, saveError, error, saving, refreshing, reload } = useWishlist(true);
    return (
      data && (
        <>
          {error && (
            <button className="retry" onClick={reload}>
              Обновить
            </button>
          )}
          <Wishlist
            items={data}
            onToggle={toggle}
            error={saveError}
            saving={saving}
            refreshing={refreshing}
          />
        </>
      )
    );
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  const button = () => container.querySelector<HTMLButtonElement>('.wish-actions button')!;
  try {
    await act(async () => root.render(<Screen />));
    await act(async () => button().click());
    expect(read).toHaveBeenCalledTimes(2);
    expect(button().getAttribute('aria-disabled')).toBe('true');
    expect(container.querySelector('[role="status"]')?.textContent).toBe('');
    await act(async () => button().click());
    expect(write).toHaveBeenCalledExactlyOnceWith(wish.card.id, true);

    await act(async () => container.querySelector<HTMLButtonElement>('.retry')?.click());
    expect(read).toHaveBeenCalledTimes(3);
    expect(button().getAttribute('aria-pressed')).toBe('true');
    expect(button().getAttribute('aria-disabled')).toBe('false');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      '«Фильм» перемещён в раздел «Готово».',
    );
    await act(async () => button().click());
    expect(write).toHaveBeenNthCalledWith(2, wish.card.id, false);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it('keeps a wishlist write locked across tab switches and retains the next confirmed choice', async () => {
  const first: GameWish = {
    card: { id: 'a', title: 'Фильм', description: '', kind: 'cinema', image: null, tags: [], meta: '' },
    watched: false,
    created_at: '2026-12-01T22:00:00Z',
  };
  let saved = first;
  const oldResponse = deferred<GameWish>();
  const read = vi.spyOn(profileApi, 'wishlist').mockImplementation(async () => [saved]);
  const write = vi
    .spyOn(profileApi, 'markWatched')
    .mockImplementationOnce(() => {
      saved = { ...first, watched: true };
      return oldResponse.promise;
    })
    .mockImplementationOnce(async () => {
      saved = first;
      return saved;
    });

  function Workspace({ active }: { active: boolean }) {
    const { data, error, saving, refreshing, saveError, toggle } = useWishlist(active);
    return (
      active &&
      data && (
        <>
          <Wishlist
            items={data}
            saving={saving}
            refreshing={refreshing}
            error={saveError}
            onToggle={toggle}
          />
          {error && <output>{error.message}</output>}
        </>
      )
    );
  }

  const container = document.createElement('div');
  const root = createRoot(container);
  const action = () => container.querySelector<HTMLButtonElement>('.wish-actions button')!;
  try {
    await act(async () => root.render(<Workspace active />));
    await act(async () => action().click());
    await act(async () => root.render(<Workspace active={false} />));
    await act(async () => root.render(<Workspace active />));
    expect(action().textContent?.trim()).toBe('Готово');
    expect(action().getAttribute('aria-disabled')).toBe('true');
    await act(async () => action().click());
    expect(write).toHaveBeenCalledTimes(1);

    await act(async () => oldResponse.resolve(saved));
    expect(action().getAttribute('aria-disabled')).toBe('false');
    read.mockRejectedValueOnce(new ApiError(503, 'Сбой обновления'));
    await act(async () => action().click());
    expect(write).toHaveBeenNthCalledWith(2, 'a', false);
    expect(action().textContent?.trim()).toBe('Посмотрено');
    expect(container.querySelector('output')?.textContent).toBe('Сбой обновления');
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it.each([true, false])(
  'announces a moved item and only restores its focus if the user still had it (%s)',
  async (staysOnCard) => {
    const wish: GameWish = {
      card: {
        id: 'one',
        title: 'Фильм',
        description: '',
        kind: 'cinema',
        image: null,
        tags: [],
        meta: '',
      },
      watched: false,
      created_at: '2026-12-01T22:00:00Z',
    };
    const save = deferred<GameWish>();
    vi.spyOn(profileApi, 'wishlist')
      .mockResolvedValueOnce([wish])
      .mockResolvedValue([{ ...wish, watched: true }]);
    vi.spyOn(profileApi, 'markWatched').mockReturnValue(save.promise);
    function Workspace() {
      const { data, saving, refreshing, toggle } = useWishlist(true);
      return (
        <>
          <button id="outside">Другой раздел</button>
          {data && (
            <Wishlist items={data} saving={saving} refreshing={refreshing} error="" onToggle={toggle} />
          )}
        </>
      );
    }
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      await act(async () => root.render(<Workspace />));
      const filter = container.querySelectorAll<HTMLButtonElement>('.segmented button')[1];
      const other = container.querySelector<HTMLButtonElement>('#outside');
      await act(async () => filter.click());
      const mark = container.querySelector<HTMLButtonElement>('.wish-actions button')!;
      mark.focus();
      await act(async () => mark.click());
      expect(document.activeElement).toBe(mark);
      if (!staysOnCard) other?.focus();
      await act(async () => save.resolve({ ...wish, watched: true }));
      expect(container.querySelector('.wish-card')).toBeNull();
      expect(document.activeElement).toBe(staysOnCard ? filter : other);
      expect(container.querySelector('[role="status"]')?.textContent).toBe(
        '«Фильм» перемещён в раздел «Готово».',
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.restoreAllMocks();
    }
  },
);

it('accepts a changed mark or a removed item from another session after a local save', async () => {
  const wish: GameWish = {
    card: {
      id: 'one',
      title: 'Фильм',
      description: '',
      kind: 'cinema',
      image: null,
      tags: [],
      meta: '',
    },
    watched: false,
    created_at: '2026-12-01T22:00:00Z',
  };
  const saved = { ...wish, watched: true };
  vi.spyOn(profileApi, 'markWatched').mockResolvedValue(saved);
  const read = vi
    .spyOn(profileApi, 'wishlist')
    .mockResolvedValueOnce([wish])
    .mockResolvedValueOnce([wish])
    .mockResolvedValueOnce([]);

  function Workspace() {
    const { data, toggle, reload } = useWishlist(true);
    const current = data?.[0];
    return (
      <>
        <output>{String(current?.watched)}</output>
        <button id="mark" onClick={() => current && void toggle(current)}>
          Сохранить
        </button>
        <button id="reload" onClick={reload}>
          Обновить
        </button>
      </>
    );
  }

  const container = document.createElement('div');
  const root = createRoot(container);
  const watched = () => container.querySelector('output')?.textContent;
  const press = async (id: string) =>
    act(async () => container.querySelector<HTMLButtonElement>(id)?.click());
  try {
    await act(async () => root.render(<Workspace />));
    expect(watched()).toBe('false');
    await press('#mark');
    expect(watched()).toBe('false');
    await press('#reload');
    expect(watched()).toBe('undefined');
    expect(read).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it.each([false, true])(
  'does not announce a move contradicted by the new wishlist (card removed: %s)',
  async (removed) => {
    const wish: GameWish = {
      card: {
        id: 'changed',
        title: 'Фильм',
        description: '',
        kind: 'cinema',
        image: null,
        tags: [],
        meta: '',
      },
      watched: false,
      created_at: '2026-12-01T22:00:00Z',
    };
    const latest = deferred<GameWish[]>();
    vi.spyOn(profileApi, 'markWatched').mockResolvedValue({ ...wish, watched: true });
    vi.spyOn(profileApi, 'wishlist').mockResolvedValueOnce([wish]).mockReturnValue(latest.promise);
    function Workspace() {
      const { data, refreshing, saving, toggle } = useWishlist(true);
      return (
        data && (
          <Wishlist items={data} refreshing={refreshing} saving={saving} error="" onToggle={toggle} />
        )
      );
    }
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () => root.render(<Workspace />));
      await act(async () => container.querySelector<HTMLButtonElement>('.wish-actions button')?.click());
      expect(container.querySelector('.wish-actions button')?.getAttribute('aria-pressed')).toBe('true');
      expect(container.querySelector('[role="status"]')?.textContent).toBe('');
      await act(async () => latest.resolve(removed ? [] : [wish]));
      expect(container.querySelector('[role="status"]')?.textContent).toBe('');
      expect(container.querySelector('.wish-actions button')?.getAttribute('aria-pressed')).toBe(
        removed ? undefined : 'false',
      );
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
    }
  },
);
