import { expect, it, vi } from 'vitest';
import { deferred } from './deferred';

it('cancels the optional VK profile request before asking for user info after a late init', async () => {
  vi.resetModules();
  const initialization = deferred<{ result: boolean }>();
  const started = deferred<void>();
  const send = vi.fn(() => {
    started.resolve();
    return initialization.promise;
  });
  vi.doMock('@vkontakte/vk-bridge', () => ({ default: { send } }));
  vi.stubGlobal('location', new URL('https://example.test/?vk_user_id=42&vk_app_id=123&sign=fixture'));
  const controller = new AbortController();
  try {
    const { vkProfile } = await import('../src/vk');
    const lookup = vkProfile(controller.signal);
    const aborted = expect(lookup).rejects.toMatchObject({ name: 'AbortError' });
    await started.promise;
    controller.abort();
    initialization.resolve({ result: true });
    await aborted;
    expect(send).toHaveBeenCalledExactlyOnceWith('VKWebAppInit');
  } finally {
    vi.doUnmock('@vkontakte/vk-bridge');
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it('copies an invitation using the browser when the VK Bridge module fails to load', async () => {
  vi.resetModules();
  vi.doMock('@vkontakte/vk-bridge', () => {
    throw new Error('Скрипт Bridge недоступен.');
  });
  vi.stubGlobal('location', new URL('https://example.test/?vk_user_id=42&vk_app_id=123&sign=fixture'));
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  try {
    const { copyInvite, inviteUrl, insideVk } = await import('../src/vk');
    expect(insideVk).toBe(true);
    await copyInvite('ABC23456');
    expect(writeText).toHaveBeenCalledExactlyOnceWith(inviteUrl('ABC23456'));
  } finally {
    vi.doUnmock('@vkontakte/vk-bridge');
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it('uses browser sharing and geolocation when the VK Bridge module fails to load', async () => {
  vi.resetModules();
  vi.doMock('@vkontakte/vk-bridge', () => {
    throw new Error('Скрипт Bridge недоступен.');
  });
  vi.stubGlobal('location', new URL('https://example.test/?vk_user_id=42&vk_app_id=123&sign=fixture'));
  const share = vi.fn(async () => undefined);
  const getCurrentPosition = vi.fn(
    (success: (position: { coords: { latitude: number; longitude: number } }) => void) => {
      success({ coords: { latitude: 55.7, longitude: 37.6 } });
    },
  );
  vi.stubGlobal('navigator', { share, geolocation: { getCurrentPosition } });
  try {
    const { shareInvite, coordinates, inviteUrl, insideVk } = await import('../src/vk');
    expect(insideVk).toBe(true);
    await shareInvite('ABC23456');
    expect(share).toHaveBeenCalledExactlyOnceWith({
      title: 'Вместе — приглашение в комнату',
      url: inviteUrl('ABC23456'),
    });
    await expect(coordinates()).resolves.toEqual({ latitude: 55.7, longitude: 37.6 });
    expect(getCurrentPosition).toHaveBeenCalledOnce();

    const controller = new AbortController();
    const inviting = shareInvite('ABC23456', controller.signal);
    controller.abort();
    await expect(inviting).rejects.toMatchObject({ name: 'AbortError' });
    expect(share).toHaveBeenCalledOnce();
  } finally {
    vi.doUnmock('@vkontakte/vk-bridge');
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it('keeps the explicit refusal of VK geolocation', async () => {
  vi.resetModules();
  vi.doMock('@vkontakte/vk-bridge', () => ({
    default: { supports: () => true, send: async () => ({ available: false }) },
  }));
  vi.stubGlobal('location', new URL('https://example.test/?vk_user_id=42&vk_app_id=123&sign=fixture'));
  const getCurrentPosition = vi.fn();
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
  try {
    const { coordinates } = await import('../src/vk');
    await expect(coordinates()).rejects.toThrow('Разрешите доступ к геопозиции');
    expect(getCurrentPosition).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock('@vkontakte/vk-bridge');
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it('does not request geolocation after the room is left while VK Bridge loads', async () => {
  vi.resetModules();
  const started = deferred<void>();
  const loaded = deferred<void>();
  const send = vi.fn(async () => ({ available: true, lat: 55.7, long: 37.6 }));
  vi.doMock('@vkontakte/vk-bridge', async () => {
    started.resolve();
    await loaded.promise;
    return { default: { supports: () => true, send } };
  });
  vi.stubGlobal('location', new URL('https://example.test/?vk_user_id=42&vk_app_id=123&sign=fixture'));
  const controller = new AbortController();
  try {
    const { coordinates } = await import('../src/vk');
    const lookup = coordinates(controller.signal);
    const aborted = expect(lookup).rejects.toMatchObject({ name: 'AbortError' });
    await started.promise;
    controller.abort();
    loaded.resolve();
    await aborted;
    expect(send).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock('@vkontakte/vk-bridge');
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it('stops waiting for browser geolocation when the room closes', async () => {
  vi.resetModules();
  vi.stubGlobal('location', new URL('https://example.test/'));
  const getCurrentPosition = vi.fn<(callback: PositionCallback) => void>();
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
  const controller = new AbortController();
  try {
    const { coordinates } = await import('../src/vk');
    const result = coordinates(controller.signal);
    const cancelled = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(getCurrentPosition).toHaveBeenCalledOnce();
    controller.abort();
    await cancelled;
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});
