import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  ApiContractError,
  currentSessionScope,
  request,
  setAccessToken,
  subscribeSessionExpiration,
} from '../src/api';
import { authMode, signInWithPassword } from '../src/auth';
import { deferred } from './deferred';

vi.mock('../src/vk', () => ({
  insideVk: true,
  signedParams: new URLSearchParams('sign=fixture&vk_user_id=42'),
}));

const account = { email: 'account@example.com', password: ' exact password ' };
const pair = { access_token: 'access-1', refresh_token: 'refresh-1', token_type: 'bearer' };
const profile = { id: 'member', username: 'login', name: 'Участник', email: account.email };
const denied = () => Response.json({ detail: 'Сессия истекла' }, { status: 401 });
const renewed = () => Response.json({ ...pair, access_token: 'access-2', refresh_token: 'refresh-2' });
const authorization = (init?: RequestInit) => new Headers(init?.headers).get('Authorization');
const read = (signal?: AbortSignal) => request('/rooms', z.array(z.string()), { signal });

afterEach(() => {
  vi.restoreAllMocks();
  setAccessToken('');
});

it.each(['login', 'register'] as const)(
  'uses the develop %s contract even inside VK',
  async (action) => {
    expect(authMode).toBe('email');
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(pair))
      .mockResolvedValueOnce(Response.json(profile))
      .mockResolvedValueOnce(Response.json([]));
    const credentials =
      action === 'login'
        ? { action, ...account }
        : { action, ...account, name: profile.name, username: profile.username };
    const user = await signInWithPassword(credentials, new AbortController().signal);
    expect(user).toEqual({
      id: profile.id,
      name: profile.name,
      username: profile.username,
      avatar: null,
    });
    await read();
    const [entry, identity, rooms] = fetch.mock.calls;
    expect(entry[0]).toBe('/api/v1/auth/' + action);
    expect(entry[1]?.method).toBe('POST');
    expect(authorization(entry[1])).toBeNull();
    expect(JSON.parse(String(entry[1]?.body))).toEqual(
      action === 'register' ? { ...account, name: profile.name, username: profile.username } : account,
    );
    expect(identity[0]).toBe('/api/v1/auth/me');
    expect(authorization(identity[1])).toBe('Bearer access-1');
    expect(authorization(rooms[1])).toBe('Bearer access-1');
  },
);

it('does not publish credentials when the profile is malformed', async () => {
  const scope = currentSessionScope();
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json(pair))
    .mockResolvedValueOnce(Response.json({}));
  await expect(
    signInWithPassword({ ...account, action: 'login' }, new AbortController().signal),
  ).rejects.toBeInstanceOf(ApiContractError);
  expect(currentSessionScope()).toBe(scope);
});

it('shares one refresh between requests, rotates both tokens and keeps room state', async () => {
  setAccessToken(pair.access_token, pair.refresh_token);
  const scope = currentSessionScope();
  const started = deferred<void>();
  const refresh = deferred<Response>();
  const late = deferred<Response>();
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(denied())
    .mockResolvedValueOnce(denied())
    .mockReturnValueOnce(late.promise)
    .mockImplementationOnce(() => {
      started.resolve();
      return refresh.promise;
    })
    .mockImplementation(async () => Response.json([]));
  const first = read();
  const second = read();
  const third = read();
  await started.promise;
  refresh.resolve(renewed());
  await Promise.all([first, second]);
  late.resolve(denied());
  await third;
  expect(fetch.mock.calls.filter(([url]) => url === '/api/v1/auth/refresh')).toHaveLength(1);
  const [, init] = fetch.mock.calls[3];
  expect(authorization(init)).toBeNull();
  expect(init?.body).toBe(JSON.stringify({ refresh_token: 'refresh-1' }));
  for (const [, retry] of fetch.mock.calls.slice(4))
    expect(authorization(retry)).toBe('Bearer access-2');
  fetch.mockResolvedValueOnce(denied()).mockResolvedValueOnce(renewed());
  await read();
  expect(fetch.mock.calls.at(-2)?.[1]?.body).toBe(JSON.stringify({ refresh_token: 'refresh-2' }));
  expect(currentSessionScope()).toBe(scope);
});

it('never replays a pending write under a new account', async () => {
  setAccessToken(pair.access_token, pair.refresh_token);
  const started = deferred<void>();
  const refresh = deferred<Response>();
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(denied())
    .mockImplementationOnce(() => {
      started.resolve();
      return refresh.promise;
    })
    .mockResolvedValueOnce(Response.json([]));
  const pending = request('/rooms', z.unknown(), { method: 'POST', body: { title: 'Вечер' } });
  await started.promise;
  setAccessToken('other-user');
  refresh.resolve(renewed());
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await read();
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(authorization(fetch.mock.calls[2][1])).toBe('Bearer other-user');
});

it('cancels only the caller that left while the token was being refreshed', async () => {
  setAccessToken(pair.access_token, pair.refresh_token);
  const started = deferred<void>();
  const refresh = deferred<Response>();
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(denied())
    .mockResolvedValueOnce(denied())
    .mockImplementationOnce(() => {
      started.resolve();
      return refresh.promise;
    })
    .mockResolvedValueOnce(Response.json([]));
  const controller = new AbortController();
  const first = read(controller.signal);
  const second = read();
  await started.promise;
  controller.abort();
  refresh.resolve(renewed());
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  await expect(second).resolves.toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(4);
});

it.each(['refresh', 'retry'])(
  'clears the session after a 401 on %s without creating a loop',
  async (stage) => {
    setAccessToken(pair.access_token, pair.refresh_token);
    const expired = vi.fn();
    const stop = subscribeSessionExpiration(expired);
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(denied())
      .mockResolvedValueOnce(stage === 'retry' ? renewed() : denied())
      .mockResolvedValueOnce(denied());
    try {
      await expect(read()).rejects.toMatchObject({ status: 401 });
      expect(fetch).toHaveBeenCalledTimes(stage === 'retry' ? 3 : 2);
      expect(expired).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  },
);
