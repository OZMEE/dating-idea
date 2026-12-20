import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { request, setAccessToken } from '../src/api';
import { z } from 'zod';
import { useSession } from '../src/useSession';
import { vkProfile } from '../src/vk';
import { deferred } from './deferred';

vi.hoisted(() => vi.stubEnv('VITE_VK_AUTH', 'signed'));

vi.mock('../src/vk', () => ({
  insideVk: true,
  signedParams: new URLSearchParams('vk_user_id=123&sign=fixture-signature'),
  vkProfile: vi.fn(),
}));

it.each([429, 404, 501])('holds login retries until Retry-After expires after %s', async (status) => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ detail: 'Повторите вход позже.' }, { status, headers: { 'Retry-After': '30' } }),
    )
    .mockResolvedValueOnce(
      Response.json({
        token: 'new-session',
        user: { id: 'server-user', username: 'vk_123', name: 'Профиль сервера', avatar: null },
      }),
    );
  vi.spyOn(globalThis, 'fetch').mockImplementation(fetch);
  vi.mocked(vkProfile).mockResolvedValue(undefined);
  function Probe() {
    const { session, retry, retryBlocked } = useSession();
    return (
      <>
        <output>{session.status}</output>
        <button aria-disabled={retryBlocked} onClick={retry}>
          Повторить вход
        </button>
      </>
    );
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  const button = () => container.querySelector<HTMLButtonElement>('button')!;
  try {
    await act(async () => root.render(<Probe />));
    expect(container.querySelector('output')?.textContent).toBe('error');
    await act(async () => button().click());
    expect(fetch).toHaveBeenCalledOnce();
    expect(button().getAttribute('aria-disabled')).toBe('true');
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(button().getAttribute('aria-disabled')).toBe('true');
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(button().getAttribute('aria-disabled')).toBe('false');
    expect(fetch).toHaveBeenCalledOnce();
    await act(async () => button().click());
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(container.querySelector('output')?.textContent).toBe('ready');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    setAccessToken('');
  }
});

it('keeps the verified session usable when the optional VK profile request rejects', async () => {
  vi.mocked(vkProfile).mockRejectedValueOnce(new Error('Bridge недоступен.'));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({
      token: 'session',
      user: { id: 'server-user', username: 'vk_123', name: 'Серверный профиль', avatar: null },
    }),
  );
  function Probe() {
    const { session } = useSession();
    return <output>{session.status === 'ready' ? session.user.name : session.status}</output>;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Probe />));
    expect(container.textContent).toBe('Серверный профиль');
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    setAccessToken('');
  }
});

it('cancels the optional profile lookup when an authenticated request expires the session', async () => {
  const profile = deferred<Awaited<ReturnType<typeof vkProfile>>>();
  const startProfile = vi.mocked(vkProfile);
  startProfile.mockClear();
  startProfile.mockReturnValueOnce(profile.promise);
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(
      Response.json({ token: 'session', user: { id: 'server-user', username: 'vk_123', avatar: null } }),
    )
    .mockResolvedValueOnce(Response.json({ detail: 'Требуется вход.' }, { status: 401 }));
  function Probe() {
    const { session } = useSession();
    return <output>{session.status}</output>;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Probe />));
    expect(container.textContent).toBe('ready');
    const signal = startProfile.mock.calls[0][0];
    await act(async () => {
      await request('/rooms', z.array(z.string())).catch(() => undefined);
    });
    expect(signal?.aborted).toBe(true);
    await act(async () => profile.resolve({ name: 'Запоздалый профиль', avatar: undefined }));
    expect(container.textContent).toBe('expired');
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    setAccessToken('');
  }
});

it('opens the app after the signed launch is verified and applies the profile when Bridge replies', async () => {
  const optionalProfile = deferred<Awaited<ReturnType<typeof vkProfile>>>();
  vi.mocked(vkProfile).mockReturnValue(optionalProfile.promise);
  const fetch = vi.fn(async () =>
    Response.json({
      token: 'session',
      user: { id: 'server-user', username: 'vk_123', name: 'Профиль сервера', avatar: null },
    }),
  );
  vi.spyOn(globalThis, 'fetch').mockImplementation(fetch);

  function Probe() {
    const { session } = useSession();
    return <output>{session.status === 'ready' ? session.user.name : session.status}</output>;
  }

  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Probe />));
    expect(container.textContent).toBe('Профиль сервера');
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/auth/vk',
      expect.objectContaining({ body: '{"launch_params":"vk_user_id=123&sign=fixture-signature"}' }),
    );
    await act(async () => optionalProfile.resolve({ name: 'Профиль ВКонтакте', avatar: undefined }));
    expect(container.textContent).toBe('Профиль ВКонтакте');
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    setAccessToken('');
  }
});
