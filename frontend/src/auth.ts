import { ApiError, request, setAccessToken } from './api';
import { profileSchema, sessionSchema } from './contracts';
import type { Profile } from './types';
import { insideVk, signedParams } from './vk';

const localDev = import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
export const authMode = insideVk ? 'vk' : localDev ? 'local' : 'external';
const developmentProfile: Profile = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'dev_user',
  username: 'dev_user',
  avatar: null,
};

export function usesDevelopmentProfile(user: Profile) {
  return import.meta.env.DEV && authMode === 'local' && user.id === developmentProfile.id;
}

export async function signIn(signal: AbortSignal): Promise<Profile> {
  if (import.meta.env.DEV && authMode === 'local') {
    try {
      return await request('/auth/me', profileSchema, { signal });
    } catch (error) {
      // Заглушку используем только при недоступном локальном входе. Отказ сервера не подменяем тестовым профилем.
      if (!(error instanceof ApiError) || ![404, 500, 501].includes(error.status)) throw error;
      return developmentProfile;
    }
  }

  if (authMode !== 'vk' || !signedParams.get('sign') || !signedParams.get('vk_user_id')) {
    throw new Error('Откройте мини-приложение из ВКонтакте.');
  }

  try {
    const { token, user } = await request('/auth/vk', sessionSchema, {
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
