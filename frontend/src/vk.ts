import { roomHash } from './invitations';
import { httpsUrl } from './contracts';

const launch = new URLSearchParams(location.search);
export const signedParams = new URLSearchParams(
  [...launch].filter(([key]) => key.startsWith('vk_') || key === 'sign'),
);
export const insideVk = signedParams.has('sign') || signedParams.has('vk_user_id');
const appId = import.meta.env.VITE_VK_APP_ID || (insideVk ? launch.get('vk_app_id') : null);

let bridgePromise: Promise<(typeof import('@vkontakte/vk-bridge'))['default']> | undefined;

function getBridge() {
  // Сбрасываем неудачную загрузку VK Bridge, чтобы повторный вход мог загрузить его заново.
  return (bridgePromise ??= import('@vkontakte/vk-bridge')
    .then((module) => module.default)
    .catch((error: unknown) => {
      bridgePromise = undefined;
      throw error;
    }));
}

function getOptionalBridge() {
  // При сбое загрузки модуля могут оставаться доступными возможности браузера.
  return getBridge().catch(() => undefined);
}

async function bridgeCall<T>(
  result: Promise<T>,
  { timeout = 4500, signal }: { timeout?: number; signal?: AbortSignal } = {},
): Promise<T> {
  let release: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    function onAbort() {
      reject(signal?.reason);
    }
    if (signal?.aborted) {
      onAbort();
      return;
    }
    const timer = setTimeout(() => reject(new Error('ВКонтакте не ответил вовремя.')), timeout);
    signal?.addEventListener('abort', onAbort, { once: true });
    release = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
  });
  try {
    const response = await Promise.race([result, interrupted]);
    signal?.throwIfAborted();
    return response;
  } finally {
    release?.();
  }
}

export async function initVk(signal?: AbortSignal) {
  signal?.throwIfAborted();
  const bridge = await getBridge();
  signal?.throwIfAborted();
  await bridgeCall(bridge.send('VKWebAppInit'), { signal });
  return bridge;
}

export async function vkProfile(signal?: AbortSignal) {
  const bridge = await initVk(signal);
  // После завершения или отмены сессии поздний ответ Init не должен запускать новый запрос Bridge.
  signal?.throwIfAborted();
  const { id, first_name, last_name, photo_100 } = await bridgeCall(bridge.send('VKWebAppGetUserInfo'), {
    signal,
  });
  if (String(id) !== signedParams.get('vk_user_id')) return undefined;
  const name = [first_name, last_name]
    .filter((part) => typeof part === 'string')
    .join(' ')
    .trim();
  return { name: name || undefined, avatar: httpsUrl.safeParse(photo_100).data };
}

export function vkAppUrl(code = '') {
  if (!appId || !/^[1-9]\d*$/.test(appId)) return undefined;
  return 'https://vk.com/app' + appId + (code ? '#' + roomHash(code) : '');
}

export function inviteUrl(code: string) {
  return vkAppUrl(code) ?? location.origin + '/#' + roomHash(code);
}

export async function shareInvite(code: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (insideVk) {
    const bridge = await getOptionalBridge();
    signal?.throwIfAborted();
    if (bridge?.supports('VKWebAppShare')) {
      if (bridge.supports('VKWebAppSetLocation')) {
        // Окно отправки ссылки VK может использовать путь мини-приложения с кодом комнаты.
        await bridgeCall(
          bridge.send('VKWebAppSetLocation', { location: roomHash(code), replace_state: true }),
          { timeout: 1200, signal },
        ).catch(() => undefined);
      }
      // Подготовка ссылки асинхронна. После ухода из комнаты окно отправки открывать уже не нужно.
      signal?.throwIfAborted();
      return bridgeCall(bridge.send('VKWebAppShare', { link: inviteUrl(code) }), {
        timeout: 120_000,
        signal,
      });
    }
  }
  if (navigator.share)
    return navigator.share({ title: 'Вместе — приглашение в комнату', url: inviteUrl(code) });
  throw new Error('В этом браузере можно скопировать ссылку приглашения.');
}

export async function copyInvite(code: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const text = inviteUrl(code);
  if (insideVk) {
    try {
      const bridge = await getBridge();
      signal?.throwIfAborted();
      if (bridge.supports('VKWebAppCopyText')) {
        await bridgeCall(bridge.send('VKWebAppCopyText', { text }), { signal });
        return;
      }
    } catch {
      // При сбое загрузки Bridge или вызова VKWebAppCopyText пробуем буфер браузера.
    }
  }
  signal?.throwIfAborted();
  await navigator.clipboard.writeText(text);
}

export async function coordinates(
  signal?: AbortSignal,
): Promise<{ latitude: number; longitude: number }> {
  signal?.throwIfAborted();
  if (insideVk) {
    const bridge = await getOptionalBridge();
    // Загрузка Bridge может завершиться уже после выхода из комнаты. Не запрашиваем разрешение после отмены.
    signal?.throwIfAborted();
    if (bridge?.supports('VKWebAppGetGeodata')) {
      const position = await bridgeCall(bridge.send('VKWebAppGetGeodata'), { timeout: 15_000, signal });
      if (position.available && Number.isFinite(position.lat) && Number.isFinite(position.long)) {
        return { latitude: position.lat, longitude: position.long };
      }
      throw new Error('Разрешите доступ к геопозиции для поиска мест рядом.');
    }
  }
  const { geolocation } = navigator;
  if (!geolocation) throw new Error('Геопозиция недоступна на этом устройстве.');
  let onAbort: (() => void) | undefined;
  try {
    const { coords } = await new Promise<GeolocationPosition>((resolve, reject) => {
      // Диалог браузера нельзя закрыть через этот API, но после выхода перестаём ждать его результат.
      onAbort = () => reject(signal?.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      geolocation.getCurrentPosition(
        resolve,
        () => reject(new Error('Разрешите доступ к геопозиции и попробуйте ещё раз.')),
        { timeout: 10_000, maximumAge: 60_000 },
      );
    });
    signal?.throwIfAborted();
    return { latitude: coords.latitude, longitude: coords.longitude };
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}
