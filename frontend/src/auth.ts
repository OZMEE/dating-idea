import { ApiError, assertCurrentSession, authRequest, currentSessionScope, setAccessToken } from './api';
import { profileSchema, sessionSchema, tokenPairSchema } from './contracts';
import type { Profile } from './types';
import { insideVk, signedParams } from './vk';

const localDev =
  import.meta.env.DEV && !insideVk && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
// В develop нет проверки подписи запуска. Сам факт открытия во ВКонтакте не удостоверяет личность.
export const authMode =
  insideVk && import.meta.env.VITE_VK_AUTH === 'signed' ? 'vk' : localDev ? 'local' : 'email';
export type AuthMethod = typeof authMode;

export class RegisteredAccountError extends Error {
  constructor(cause: unknown) {
    super('Аккаунт создан. Не удалось загрузить профиль. Войдите по почте.', { cause });
  }
}

export type AccountCredentials = { email: string; password: string } & (
  { action: 'login' } | { action: 'register'; name: string; username: string }
);

export async function signInWithPassword(
  credentials: AccountCredentials,
  signal: AbortSignal,
): Promise<Profile> {
  const scope = currentSessionScope();
  const { action, ...body } = credentials;
  const pair = await authRequest(
    action === 'register' ? '/auth/register' : '/auth/login',
    tokenPairSchema,
    {
      method: 'POST',
      body,
      signal,
    },
  );
  assertCurrentSession(scope, signal);
  // В режиме разработки запрос без Bearer вернул бы dev_user вместо владельца аккаунта.
  let user: Profile;
  try {
    user = await authRequest('/auth/me', profileSchema, { signal }, pair.access_token);
  } catch (error) {
    assertCurrentSession(scope, signal);
    // Аккаунт уже сохранён на сервере. Повторная регистрация приведёт к ошибке дубликата.
    if (action === 'register') throw new RegisteredAccountError(error);
    throw error;
  }
  assertCurrentSession(scope, signal);
  setAccessToken(pair.access_token, pair.refresh_token);
  return user;
}

export async function signIn(signal: AbortSignal): Promise<Profile> {
  if (import.meta.env.DEV && authMode === 'local') {
    return authRequest('/auth/me', profileSchema, { signal });
  }

  if (authMode !== 'vk' || !signedParams.get('sign') || !signedParams.get('vk_user_id')) {
    throw new Error('Откройте мини-приложение из ВКонтакте.');
  }

  try {
    const { token, user } = await authRequest('/auth/vk', sessionSchema, {
      method: 'POST',
      body: { launch_params: signedParams.toString() },
      signal,
    });
    signal.throwIfAborted();
    setAccessToken(token);
    return user;
  } catch (error) {
    if (error instanceof ApiError && [404, 501].includes(error.status))
      throw new ApiError(error.status, 'Вход через ВКонтакте пока недоступен.', error.retryAt);
    throw error;
  }
}
