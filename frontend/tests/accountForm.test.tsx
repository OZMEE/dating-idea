import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { setAccessToken } from '../src/api';
import { deferred } from './deferred';

const tokens = { access_token: 'access', refresh_token: 'refresh', token_type: 'bearer' };
const profile = { id: 'login-1', username: 'login', name: 'Пользователь', email: 'login@example.com' };
const unauthorized = () => Response.json({ detail: 'Требуется авторизация' }, { status: 401 });

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
  setAccessToken('');
});

async function openForm() {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  await act(async () => root.render(<App />));
  const click = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find(
      (item) => item.textContent?.trim() === label,
    );
    if (!button) throw new Error('Не найдена кнопка «' + label + '»');
    await act(async () => button.click());
  };
  const fill = (name: string, value: string) => {
    container.querySelector<HTMLInputElement>('input[name="' + name + '"]')!.value = value;
  };
  const submit = async () => {
    fill('email', profile.email);
    fill('password', 'pass');
    await act(async () => container.querySelector('form')!.requestSubmit());
  };
  const close = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  return { container, click, fill, submit, close };
}

it('uses the account form when local access is denied and clears the workspace on logout', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(unauthorized())
    .mockResolvedValueOnce(Response.json(tokens))
    .mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(Response.json([]));
  const { container, click, submit, close } = await openForm();
  try {
    expect(container.textContent).not.toContain('dev_user');
    await submit();
    expect(container.textContent).toContain('Спланируем вечер?');
    await click('Профиль');
    expect(container.textContent).toContain('@login');
    await click('Выйти');
    expect(container.textContent).toContain('Вход в «Вместе»');
    expect(container.textContent).not.toContain('@login');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/v1/auth/me',
      '/api/v1/auth/login',
      '/api/v1/auth/me',
      '/api/v1/rooms',
    ]);
  } finally {
    await close();
  }
});

it('offers login instead of registering twice if reading the new profile fails', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(unauthorized())
    .mockResolvedValueOnce(Response.json(tokens, { status: 201 }))
    .mockResolvedValueOnce(Response.json({}, { status: 503 }));
  const { container, click, fill, submit, close } = await openForm();
  try {
    await click('Создать аккаунт');
    fill('name', profile.name);
    fill('username', profile.username);
    await submit();
    expect(container.querySelector('[role=alert]')?.textContent).toContain('Аккаунт создан');
    expect(container.querySelector('input[name=username]')).toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[name=email]')?.value).toBe(profile.email);
    expect(container.querySelector<HTMLInputElement>('input[name=password]')?.value).toBe('');
    expect(fetch.mock.calls[1][0]).toBe('/api/v1/auth/register');
  } finally {
    await close();
  }
});

it('does not open a fake profile or fetch rooms when the local backend fails', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({}, { status: 500 }));
  const { container, close } = await openForm();
  try {
    expect(container.textContent).toContain('Не удалось войти');
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    await close();
  }
});

it('blocks duplicate login submissions while waiting for the server', async () => {
  const pending = deferred<Response>();
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(unauthorized())
    .mockReturnValueOnce(pending.promise);
  const { container, submit, close } = await openForm();
  try {
    await submit();
    await submit();
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(async () => pending.resolve(unauthorized()));
    expect(container.querySelector('[role=alert]')?.textContent).toContain('Требуется авторизация');
    expect(container.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(false);
  } finally {
    await close();
  }
});
