import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { SwipeDeck } from '../src/SwipeDeck';
import type { Card } from '../src/types';
import type { RoomActionResult } from '../src/useRoomAction';
import { deferred } from './deferred';

it.each([
  ['https://openstreetmap.org/node/1', true],
  ['https://www.openstreetmap.org/node/1', true],
  ['https://example.test/node/1', false],
])('shows OpenStreetMap attribution on a voting card for %s (%s)', async (url, attributed) => {
  const card: Card = {
    id: 'a',
    title: 'Место',
    kind: 'places',
    description: '',
    tags: [],
    image: null,
    meta: '',
    url,
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<SwipeDeck deck={[card]} done={0} total={1} busy={false} onVote={vi.fn()} />),
    );
    const source = container.querySelector<HTMLAnchorElement>('.source-link');
    if (attributed) {
      expect(source?.textContent).toBe('© OpenStreetMap');
      expect(source?.href).toBe(url);
    } else {
      expect(source).toBeNull();
    }
  } finally {
    await act(async () => root.unmount());
  }
});

it('recenters the card and clears the swipe stamp when the gesture turns vertical', async () => {
  const card: Card = {
    id: 'a',
    title: 'Карточка',
    kind: null,
    description: '',
    tags: [],
    image: null,
    meta: '',
  };
  const onVote = vi.fn();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<SwipeDeck deck={[card]} done={0} total={1} busy={false} onVote={onVote} />),
    );
    const article = container.querySelector('article')!;
    article.setPointerCapture = vi.fn();
    const send = (type: string, clientX: number, clientY: number) =>
      article.dispatchEvent(
        new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true, clientX, clientY }),
      );
    await act(async () => {
      send('pointerdown', 100, 100);
      send('pointermove', 200, 125);
    });
    expect(article.style.getPropertyValue('--swipe-x')).toBe('100px');
    expect(article.querySelector('.swipe-stamp')?.textContent).toBe('ЛАЙК');
    await act(async () => send('pointermove', 200, 250));
    expect(article.style.getPropertyValue('--swipe-x')).toBe('0px');
    expect(article.querySelector('.swipe-stamp')).toBeNull();
    await act(async () => send('pointerup', 200, 250));
    expect(onVote).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('starts the exit animation from the release point when the last pointer move is delayed', async () => {
  const card: Card = {
    id: 'release',
    title: 'Вариант',
    kind: null,
    description: '',
    tags: [],
    image: null,
    meta: '',
  };
  const request = deferred<RoomActionResult>();
  const onVote = vi.fn(() => request.promise);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  vi.useFakeTimers();
  try {
    await act(async () =>
      root.render(<SwipeDeck deck={[card]} done={0} total={1} busy={false} onVote={onVote} />),
    );
    const article = container.querySelector('article')!;
    article.setPointerCapture = vi.fn();
    const send = (type: string, clientX: number) =>
      article.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerId: 1,
          isPrimary: true,
          clientX,
          clientY: 100,
        }),
      );
    await act(async () => {
      send('pointerdown', 100);
      send('pointermove', 140);
    });
    await act(async () => send('pointerup', 240));
    expect(onVote).toHaveBeenCalledExactlyOnceWith(card, 'like');
    expect(article.classList.contains('swipe-exit-like')).toBe(true);
    expect(article.style.getPropertyValue('--swipe-x')).toBe('140px');
    await act(async () => request.resolve({ status: 'succeeded' }));
  } finally {
    await act(async () => root.unmount());
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    container.remove();
  }
});

it('keeps the active gesture when another pointer loses capture', async () => {
  const card: Card = {
    id: 'capture',
    title: 'Вариант',
    kind: null,
    description: '',
    tags: [],
    image: null,
    meta: '',
  };
  const onVote = vi.fn(async (): Promise<RoomActionResult> => ({ status: 'skipped' }));
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<SwipeDeck deck={[card]} done={0} total={1} busy={false} onVote={onVote} />),
    );
    const article = container.querySelector('article')!;
    article.setPointerCapture = vi.fn();
    const send = (type: string, pointerId: number, clientX: number) =>
      article.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerId,
          isPrimary: true,
          clientX,
          clientY: 100,
        }),
      );
    await act(async () => {
      send('pointerdown', 2, 100);
      send('pointermove', 2, 140);
    });
    await act(async () => send('lostpointercapture', 1, 100));
    expect(article.style.getPropertyValue('--swipe-x')).toBe('40px');
    await act(async () => send('pointerup', 2, 240));
    expect(onVote).toHaveBeenCalledExactlyOnceWith(card, 'like');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(['keyboard', 'temporarily busy'] as const)(
  'discards an old drag after a %s interruption',
  async (interruption) => {
    const card: Card = {
      id: 'interrupt',
      title: 'Вариант',
      kind: null,
      description: '',
      tags: [],
      image: null,
      meta: '',
    };
    const onVote = vi.fn(async (): Promise<RoomActionResult> => ({
      status: 'failed',
      error: new Error('Временный сбой.'),
    }));
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const render = (busy: boolean) =>
      root.render(<SwipeDeck deck={[card]} done={0} total={1} busy={busy} onVote={onVote} />);
    try {
      await act(async () => render(false));
      const article = container.querySelector('article')!;
      article.setPointerCapture = vi.fn();
      const send = (type: string, clientX: number) =>
        article.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            pointerId: 1,
            isPrimary: true,
            clientX,
            clientY: 100,
          }),
        );
      await act(async () => {
        send('pointerdown', 100);
        send('pointermove', 150);
      });
      if (interruption === 'keyboard') {
        await act(async () =>
          article.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft' })),
        );
      } else {
        await act(async () => render(true));
        await act(async () => render(false));
      }
      await act(async () => send('pointerup', 250));
      expect(article.style.getPropertyValue('--swipe-x')).toBe('0px');
      expect(onVote.mock.calls).toEqual(interruption === 'keyboard' ? [[card, 'pass']] : []);
      await act(async () => {
        send('pointerdown', 100);
        send('pointerup', 250);
      });
      expect(onVote).toHaveBeenLastCalledWith(card, 'like');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);

it('discards a veto confirmation after another card becomes the top of the deck', async () => {
  const first: Card = {
    id: 'veto',
    title: 'Первая',
    kind: null,
    description: '',
    tags: [],
    image: null,
    meta: '',
  };
  const second = { ...first, id: 'new-top', title: 'Вторая' };
  const onVote = vi.fn(async (): Promise<RoomActionResult> => ({ status: 'skipped' }));
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const render = (top: Card) =>
    root.render(
      <SwipeDeck deck={[top]} done={0} total={1} busy={false} onVote={onVote} weightedVoting />,
    );
  try {
    await act(async () => render(first));
    const veto = container.querySelector<HTMLButtonElement>('.vote-button.veto')!;
    await act(async () => veto.click());
    expect(container.querySelector('dialog p')?.textContent).toContain(first.title);
    await act(async () => render(second));
    expect(container.querySelector('dialog')).toBeNull();
    await act(async () => render(first));
    expect(container.querySelector('dialog')).toBeNull();
    expect(onVote).not.toHaveBeenCalled();
    await act(async () => veto.click());
    await act(async () => container.querySelector<HTMLButtonElement>('dialog .danger')?.click());
    expect(onVote).toHaveBeenCalledExactlyOnceWith(first, 'veto');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('submits the vote before the animation and keeps it when the screen unmounts', async () => {
  const card: Card = {
    id: 'a',
    kind: 'cinema',
    image: null,
    tags: [],
    title: 'Карточка',
    description: '',
    meta: 'Фильм',
  };
  const onVote = vi.fn(async (): Promise<RoomActionResult> => ({ status: 'succeeded' }));
  const container = document.createElement('div');
  const root = createRoot(container);
  document.body.append(container);
  vi.useFakeTimers();

  try {
    await act(async () =>
      root.render(<SwipeDeck deck={[card]} done={0} total={1} busy={false} onVote={onVote} />),
    );
    await act(async () => container.querySelector<HTMLButtonElement>('.vote-button.like')?.click());
    expect(onVote).toHaveBeenCalledExactlyOnceWith(card, 'like');
    await act(async () => root.unmount());
    await vi.runAllTimersAsync();
    expect(onVote).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
    container.remove();
  }
});

it('restores a rejected card before the exit animation finishes', async () => {
  const card: Card = {
    id: 'a',
    title: 'Вариант',
    kind: null,
    description: '',
    tags: [],
    image: null,
    meta: '',
  };
  const onVote = vi.fn(async (): Promise<RoomActionResult> => ({
    status: 'failed',
    error: new Error('Голос отклонён.'),
  }));
  const container = document.createElement('div');
  const root = createRoot(container);
  vi.useFakeTimers();
  try {
    await act(async () =>
      root.render(<SwipeDeck deck={[card]} done={0} total={1} busy={false} onVote={onVote} />),
    );
    const like = container.querySelector<HTMLButtonElement>('.vote-button.like')!;
    await act(async () => like.click());
    expect(container.querySelector('.swipe-exit-like')).toBeNull();
    expect(container.querySelector('.swipe-card h3')?.textContent).toBe(card.title);
    expect(like.getAttribute('aria-disabled')).toBe('false');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

it('keeps focus on the deck and accepts another key after replacing the card', async () => {
  const first: Card = {
    id: 'a',
    title: 'Первая',
    kind: null,
    description: '',
    tags: [],
    image: null,
    meta: '',
  };
  const second: Card = { ...first, id: 'b', title: 'Вторая' };
  const onVote = vi.fn(async (): Promise<RoomActionResult> => ({ status: 'succeeded' }));
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const render = (card: Card) =>
    root.render(<SwipeDeck deck={[card]} done={0} total={2} busy={false} onVote={onVote} />);
  vi.useFakeTimers();
  try {
    await act(async () => render(first));
    const stage = container.querySelector<HTMLElement>('.swipe-stage');
    stage?.focus();
    await act(async () =>
      stage?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })),
    );
    await act(async () => {
      render(second);
      await vi.runAllTimersAsync();
    });
    expect(container.querySelector('.swipe-card h3')?.textContent).toBe('Вторая');
    expect(document.activeElement).toBe(stage);
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
      ),
    );
    expect(onVote).toHaveBeenNthCalledWith(1, first, 'like');
    expect(onVote).toHaveBeenNthCalledWith(2, second, 'pass');
  } finally {
    await act(async () => root.unmount());
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    container.remove();
  }
});

it('keeps the vote button focused and blocks repeated activation while submitting', async () => {
  const first: Card = {
    id: 'a',
    title: 'Первая',
    kind: null,
    description: '',
    tags: [],
    image: null,
    meta: '',
  };
  const second = { ...first, id: 'b', title: 'Вторая' };
  const saved = deferred<RoomActionResult>();
  const onVote = vi
    .fn()
    .mockReturnValueOnce(saved.promise)
    .mockResolvedValueOnce({ status: 'succeeded' });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  vi.useFakeTimers();

  try {
    await act(async () =>
      root.render(<SwipeDeck deck={[first, second]} done={0} total={2} busy={false} onVote={onVote} />),
    );
    const like = container.querySelector<HTMLButtonElement>('.vote-button.like')!;
    like.focus();
    await act(async () => like.click());
    expect(like.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(like);
    await act(async () => like.click());
    expect(onVote).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(container.querySelector('.swipe-status[role="status"]')?.textContent).toBe(
      'Отправляем голос…',
    );

    await act(async () => {
      root.render(<SwipeDeck deck={[second]} done={1} total={2} busy={false} onVote={onVote} />);
      saved.resolve({ status: 'succeeded' });
      await vi.runAllTimersAsync();
    });
    expect(container.querySelector('.swipe-card h3')?.textContent).toBe('Вторая');
    expect(container.querySelector('.swipe-status')).toBeNull();
    expect(document.activeElement).toBe(like);
    expect(like.getAttribute('aria-disabled')).toBe('false');
    await act(async () => like.click());
    expect(onVote).toHaveBeenNthCalledWith(2, second, 'like');
  } finally {
    await act(async () => root.unmount());
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    container.remove();
  }
});

it.each([true, false])(
  'announces completion and preserves a focus change outside the deck (%s)',
  async (moveFocus) => {
    const card: Card = {
      id: 'a',
      title: 'Последняя карточка',
      kind: null,
      description: '',
      tags: [],
      image: null,
      meta: '',
    };
    const saved = deferred<RoomActionResult>();
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const render = (deck: Card[]) =>
      root.render(
        <>
          <button id="outside">Другой раздел</button>
          <SwipeDeck
            deck={deck}
            done={1 - deck.length}
            total={1}
            busy={false}
            onVote={() => saved.promise}
          />
        </>,
      );
    vi.useFakeTimers();

    try {
      await act(async () => render([card]));
      const like = container.querySelector<HTMLButtonElement>('.vote-button.like')!;
      const outside = container.querySelector<HTMLButtonElement>('#outside')!;
      const announcement = container.querySelector('.swipe-announcement[role="status"]');
      expect(announcement?.textContent).toBe('');
      like.focus();
      await act(async () => like.click());
      if (moveFocus) outside.focus();
      await act(async () => {
        render([]);
        saved.resolve({ status: 'succeeded' });
        await vi.runAllTimersAsync();
      });
      const completion = container.querySelector('.empty h2');
      expect(completion?.textContent).toBe('Вы проголосовали');
      expect(announcement?.textContent).toBe('Вы проголосовали');
      expect(document.activeElement).toBe(moveFocus ? outside : completion);
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      container.remove();
    }
  },
);
