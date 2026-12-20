import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ProfilePage } from '../src/Library';
import { JoinForm, OptionDialog, RoomSettingsDialog } from '../src/RoomForms';
import { RoomInvitation, UnavailableRoom, WinnerCard } from '../src/RoomParts';
import { Avatar, CardImage, Dialog } from '../src/ui';
import * as vk from '../src/vk';
import { deferred } from './deferred';

it('dismisses the dialog only when the pointer gesture starts and ends on the backdrop', async () => {
  const close = vi.fn();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Dialog title="Настройки" onClose={close}>
          <input aria-label="Название" />
        </Dialog>,
      ),
    );
    const dialog = container.querySelector('dialog')!;
    const input = dialog.querySelector('input')!;
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 300, 300));
    const press = (target: HTMLElement, clientX: number) =>
      target.dispatchEvent(
        Object.assign(new MouseEvent('pointerdown', { bubbles: true, clientX, clientY: 150 }), {
          isPrimary: true,
        }),
      );
    const click = (clientX: number) =>
      dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX, clientY: 150 }));

    await act(async () => {
      press(input, 150);
      click(10);
      press(dialog, 10);
      click(150);
      press(dialog, 150);
      click(10);
    });
    expect(close).not.toHaveBeenCalled();
    await act(async () => {
      press(dialog, 10);
      click(10);
    });
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('allows a default name on creation and requires a name when editing', async () => {
  const save = vi.fn();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const shared = {
    kind: 'standard' as const,
    mode: 'cinema' as const,
    busy: false,
    error: '',
    onClose: vi.fn(),
    onSave: save,
  };
  try {
    await act(async () => root.render(<RoomSettingsDialog key="create" {...shared} />));
    await act(async () => container.querySelector('form')?.requestSubmit());
    expect(save).toHaveBeenCalledExactlyOnceWith('Киновечер', false);

    await act(async () =>
      root.render(
        <RoomSettingsDialog key="edit" {...shared} existing={{ title: 'Пятничный киносеанс' }} />,
      ),
    );
    const input = container.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '   ');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.querySelector<HTMLButtonElement>('form .primary')?.disabled).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Введите название комнаты.');
    await act(async () => container.querySelector('form')?.requestSubmit());
    expect(save).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(['Год от', 'Год до'])('validates fractional years in the cinema form (%s)', async (label) => {
  const save = vi.fn();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <RoomSettingsDialog
          kind="game"
          mode="cinema"
          busy={false}
          error=""
          onClose={vi.fn()}
          onSave={save}
        />,
      ),
    );
    const field = [...container.querySelectorAll('label')]
      .find((element) => element.textContent?.trim() === label)!
      .querySelector('input')!;
    const saveButton = container.querySelector<HTMLButtonElement>('form .primary')!;
    const enter = (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    await act(async () => enter(label === 'Год от' ? '2000.5' : '2005.5'));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Укажите целые годы от 1900 до 2100.',
    );
    expect(saveButton.disabled).toBe(true);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    await act(async () => enter(label === 'Год от' ? '2000' : '2005'));
    expect(saveButton.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await act(async () => container.querySelector('form')?.requestSubmit());
    expect(save).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('joins the room code from a pasted URL and rejects an overlong plain code', async () => {
  const onJoin = vi.fn();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<JoinForm onJoin={onJoin} busy={false} error="" />));
    const input = container.querySelector<HTMLInputElement>('input')!;
    const form = container.querySelector<HTMLFormElement>('form')!;
    const submit = container.querySelector<HTMLButtonElement>('button')!;
    const enter = (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    await act(async () => enter('ABC234567'));
    expect(submit.disabled).toBe(true);
    await act(async () => form.requestSubmit());
    expect(onJoin).not.toHaveBeenCalled();
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'https://vk.com/app321098#room=abc23456');
    await act(async () =>
      input.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }),
      ),
    );
    expect(input.value).toBe('ABC23456');
    await act(async () => form.requestSubmit());
    expect(onJoin).toHaveBeenCalledExactlyOnceWith('ABC23456');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('preserves a manually entered link and rejects a code with unexpected punctuation', async () => {
  const onJoin = vi.fn();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<JoinForm onJoin={onJoin} busy={false} error="" />));
    const input = container.querySelector<HTMLInputElement>('input')!;
    const submit = container.querySelector<HTMLButtonElement>('button')!;
    const enter = (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    await act(async () => enter('abc!234'));
    expect(input.value).toBe('abc!234');
    expect(submit.disabled).toBe(true);
    await act(async () => enter(''));
    const link = 'https://vk.com/app321098#room=abc23456';
    for (const character of link) {
      await act(async () => enter(input.value + character));
    }
    expect(input.value).toBe(link);
    expect(submit.disabled).toBe(false);
    await act(async () => submit.click());
    expect(onJoin).toHaveBeenCalledExactlyOnceWith('ABC23456');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(['', 'ABC234'])('associates the server error with the submitted code (%j)', async (initial) => {
  const onJoin = vi.fn();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const render = (error: string) =>
    root.render(<JoinForm onJoin={onJoin} busy={false} error={error} initial={initial} inline />);
  const enter = (value: string) => {
    const input = container.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const submit = () => container.querySelector<HTMLFormElement>('form')?.requestSubmit();
  try {
    await act(async () => render(initial ? 'Комната не найдена.' : ''));
    if (!initial) {
      await act(async () => enter('abc 234'));
      await act(async () => submit());
      expect(onJoin).toHaveBeenCalledExactlyOnceWith('ABC234');
      await act(async () => render('Комната не найдена.'));
    }
    const notice = container.querySelector('[role="alert"]')!;
    expect(notice.textContent).toBe('Комната не найдена.');
    expect(container.querySelector('input')?.getAttribute('aria-describedby')?.split(' ')).toContain(
      notice.id,
    );
    await act(async () => enter('NEW234'));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await act(async () => submit());
    expect(onJoin).toHaveBeenLastCalledWith('NEW234');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(['input', 'button'])('keeps focus on the invitation form %s while joining', async (selector) => {
  const join = vi.fn();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const render = (busy: boolean, error = '') =>
    root.render(<JoinForm onJoin={join} busy={busy} initial="ABC23456" error={error} />);
  try {
    await act(async () => render(false));
    const control = container.querySelector<HTMLElement>(selector)!;
    const field = container.querySelector('input')!;
    const form = container.querySelector('form')!;
    control.focus();
    await act(async () => form.requestSubmit());
    expect(join).toHaveBeenCalledExactlyOnceWith('ABC23456');
    await act(async () => render(true));
    expect(field.readOnly).toBe(true);
    expect(container.querySelector('button')?.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(control);
    await act(async () => form.requestSubmit());
    expect(join).toHaveBeenCalledOnce();
    await act(async () => render(false, 'Комната не найдена.'));
    expect(field.readOnly).toBe(false);
    expect(document.activeElement).toBe(control);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Комната не найдена.');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([true, false])('places focus after access is lost (focus was inside: %s)', async (wasInside) => {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const render = (accessible: boolean) =>
    root.render(
      <>
        <button id="section">История</button>
        {accessible ? <button id="vote">Лайк</button> : <UnavailableRoom goHome={vi.fn()} />}
      </>,
    );
  try {
    await act(async () => render(true));
    container.querySelector<HTMLButtonElement>(wasInside ? '#vote' : '#section')?.focus();
    await act(async () => render(false));
    const heading = container.querySelector('h1');
    expect(heading?.textContent).toBe('Комната больше недоступна');
    expect(document.activeElement).toBe(wasInside ? heading : container.querySelector('#section'));
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('accepts 500 Unicode characters and reports an overlong description without trimming it', async () => {
  const onAdd = vi.fn();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<OptionDialog onClose={vi.fn()} onAdd={onAdd} busy={false} error="" />),
    );
    const title = container.querySelector<HTMLInputElement>('input')!;
    const description = container.querySelector<HTMLTextAreaElement>('textarea')!;
    const form = container.querySelector<HTMLFormElement>('form')!;
    const submit = container.querySelector<HTMLButtonElement>('form .primary')!;
    const setDescription = (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        description,
        value,
      );
      description.dispatchEvent(new Event('input', { bubbles: true }));
    };
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(title, 'Фильм');
      title.dispatchEvent(new Event('input', { bubbles: true }));
      setDescription('😀'.repeat(501));
    });
    expect(Array.from(description.value)).toHaveLength(501);
    expect(submit.disabled).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('500 символов');
    await act(async () => form.requestSubmit());
    expect(onAdd).not.toHaveBeenCalled();
    const valid = '😀'.repeat(500);
    await act(async () => setDescription(valid));
    expect(submit.disabled).toBe(false);
    await act(async () => form.requestSubmit());
    expect(onAdd).toHaveBeenCalledExactlyOnceWith({ title: 'Фильм', description: valid });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('retries both avatar and card images when their URLs change after loading errors', async () => {
  function Images({ url }: { url: string }) {
    return (
      <>
        <Avatar user={{ name: 'Тестовый пользователь', avatar: url }} />
        <CardImage
          card={{
            id: 'card',
            title: 'Вариант',
            description: '',
            kind: null,
            image: url,
            tags: [],
            meta: '',
          }}
        />
      </>
    );
  }

  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Images url="/missing.png" />));
    const images = container.querySelectorAll('img');
    expect(images).toHaveLength(2);
    await act(async () => images.forEach((image) => image.dispatchEvent(new Event('error'))));
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(container.querySelector('.avatar')?.textContent).toBe('ТП');

    await act(async () => root.render(<Images url="/updated.png" />));
    expect(container.querySelectorAll('img[src="/updated.png"]')).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
  }
});

it.each([
  ['🦊 Лера', '🦊Л'],
  ['👩‍💻 Маша', '👩‍💻М'],
  ['🇷🇺 Лера', '🇷🇺Л'],
  ['е\u0308лка Лист', 'Е\u0308Л'],
])('keeps complete graphemes in the fallback avatar for %s', async (name, initials) => {
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Avatar user={{ name, avatar: null }} />));
    expect(container.querySelector('.avatar')?.textContent).toBe(initials);
  } finally {
    await act(async () => root.unmount());
  }
});

it('starts only one share operation while the invitation is being prepared', async () => {
  const pending = deferred<void>();
  const share = vi.spyOn(vk, 'shareInvite').mockReturnValue(pending.promise);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<RoomInvitation code="ABC23456" mode={null} />));
    const button = Array.from(container.querySelectorAll('button')).find(
      ({ textContent }) => textContent?.trim() === 'Поделиться',
    )!;
    await act(async () => {
      button.click();
      button.click();
    });
    expect(share).toHaveBeenCalledExactlyOnceWith('ABC23456', expect.any(AbortSignal));
    expect(button.disabled).toBe(true);
    await act(async () => pending.resolve());
    expect(button.disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it('clears the previous copy success when the current clipboard write fails', async () => {
  const pending = deferred<void>();
  const copy = vi
    .spyOn(vk, 'copyInvite')
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(async () => {
      await pending.promise;
      throw new DOMException('Denied', 'NotAllowedError');
    });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<RoomInvitation code="ABC23456" mode={null} />));
    const button = container.querySelector<HTMLButtonElement>('.lobby-actions button')!;
    await act(async () => button.click());
    expect(button.textContent).toBe('Скопировано');

    await act(async () => {
      button.click();
      button.click();
    });
    expect(copy).toHaveBeenCalledTimes(2);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.textContent).toBe('Копировать ссылку');
    await act(async () => pending.resolve());
    expect(container.querySelector('dialog input')?.getAttribute('value')).toBe(
      vk.inviteUrl('ABC23456'),
    );
    await act(async () => container.querySelector<HTMLButtonElement>('dialog button')?.click());
    expect(container.querySelector('dialog')).toBeNull();
    expect(button.textContent).toBe('Копировать ссылку');
    expect(button.getAttribute('aria-disabled')).toBe('false');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  }
});

it.each([
  ['https://openstreetmap.org/node/1', '© OpenStreetMap'],
  ['https://www.kinopoisk.ru/film/1/', 'Кинопоиск'],
  ['https://example.com/place', 'Открыть источник'],
])('uses the source hostname for the winner link %s', async (url, label) => {
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <WinnerCard
          card={{
            id: 'card',
            title: 'Вариант',
            description: '',
            kind: 'places',
            image: null,
            tags: [],
            meta: '',
            url,
          }}
        />,
      ),
    );
    const link = container.querySelector('a');
    expect(link?.getAttribute('href')).toBe(url);
    expect(link?.textContent?.trim()).toBe(label);
  } finally {
    await act(async () => root.unmount());
  }
});

it('scales unsorted taste counts against the highest count in their own category', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const user = { id: 'user', name: 'Пользователь', username: 'user', avatar: null };
  const tastes = {
    cinema: [
      { name: 'Драма', count: 1 },
      { name: 'Комедия', count: 5 },
    ],
    places: [
      { name: 'Русская', count: 4 },
      { name: 'Итальянская', count: 2 },
    ],
  };
  try {
    await act(async () =>
      root.render(<ProfilePage user={user} tastes={tastes} method="vk" signOut={vi.fn()} />),
    );
    const bars = Array.from(container.querySelectorAll<HTMLElement>('.taste-track span'));
    expect(bars.map((bar) => bar.style.width)).toEqual(['20%', '100%', '100%', '50%']);
  } finally {
    await act(async () => root.unmount());
  }
});
