import { useEffect, useState } from 'react';
import {
  ApiError,
  errorMessage,
  readRetryNotBefore,
  setAccessToken,
  subscribeSessionExpiration,
} from './api';
import { authMode, signIn, type AuthMethod } from './auth';
import { scheduleDeadline } from './dates';
import type { Profile } from './types';
import { vkProfile } from './vk';

export type Session =
  | { status: 'loading' }
  | { status: 'account'; expired?: boolean }
  | { status: 'error'; message: string }
  | { status: 'expired' }
  | { status: 'ready'; user: Profile; method: AuthMethod };

// Запоминаем только выбор формы входа на localhost. При перезагрузке приглашение
// не должно автоматически открыться от имени dev_user после смены аккаунта.
const preferEmailKey = 'vmeste.preferEmail';

function rememberLoginMethod(useEmail: boolean) {
  if (authMode !== 'local') return;
  try {
    if (useEmail) sessionStorage.setItem(preferEmailKey, '1');
    else sessionStorage.removeItem(preferEmailKey);
  } catch {
    // При запрете хранилища выбор действует до перезагрузки вкладки.
  }
}

function initialSession(): Session {
  if (authMode === 'email') return { status: 'account' };
  if (authMode === 'local') {
    try {
      if (sessionStorage.getItem(preferEmailKey)) return { status: 'account' };
    } catch {
      // Хранилище вкладки может быть недоступно во встроенном браузере.
    }
  }
  return { status: 'loading' };
}

export function useSession() {
  const [session, setSession] = useState<Session>(initialSession);
  const [attempt, setAttempt] = useState(session.status === 'loading' ? 1 : 0);
  const [retryAt, setRetryAt] = useState(0);
  const [localAvailable, setLocalAvailable] = useState(authMode === 'local');

  useEffect(() => {
    return subscribeSessionExpiration(() => {
      setAttempt(0);
      setSession(authMode === 'vk' ? { status: 'expired' } : { status: 'account', expired: true });
    });
  }, []);

  useEffect(() => {
    if (!attempt || authMode === 'email') return;
    const controller = new AbortController();
    const { signal } = controller;
    const signingIn = signIn(signal);
    const displayProfile = authMode === 'vk' ? vkProfile(signal).catch(() => undefined) : undefined;
    void signingIn
      .then(async (user) => {
        if (signal.aborted) return;
        setSession({ status: 'ready', user, method: authMode });
        // Информация из Bridge только дополняет профиль после подтверждения личности сервером.
        const display = await displayProfile;
        if (!display || signal.aborted) return;
        setSession((current) =>
          current.status === 'ready' && current.user.id === user.id
            ? {
                ...current,
                user: {
                  ...current.user,
                  name: display.name ?? current.user.name,
                  avatar: display.avatar ?? current.user.avatar,
                },
              }
            : current,
        );
      })
      .catch((error) => {
        if (signal.aborted) return;
        const notBefore = readRetryNotBefore(error);
        if (notBefore > performance.now()) setRetryAt(notBefore);
        controller.abort();
        if (authMode === 'local' && error instanceof ApiError && error.status === 401) {
          setLocalAvailable(false);
          setSession({ status: 'account' });
          return;
        }
        setSession({ status: 'error', message: errorMessage(error) });
      });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (!retryAt) return;
    // После паузы снова разрешаем ручной вход. Запрос автоматически не отправляется.
    return scheduleDeadline(
      () => retryAt - performance.now(),
      () => setRetryAt(0),
    );
  }, [retryAt]);

  function retry() {
    if (session.status === 'loading' || performance.now() < retryAt) return;
    rememberLoginMethod(false);
    setSession({ status: 'loading' });
    setAttempt((value) => value + 1);
  }

  function signOut() {
    setAccessToken('');
    setAttempt(0);
    rememberLoginMethod(true);
    setSession({ status: 'account' });
  }

  function enterAccount(user: Profile) {
    rememberLoginMethod(true);
    setSession({ status: 'ready', user, method: 'email' });
  }

  return { session, retry, retryBlocked: retryAt > 0, localAvailable, signOut, enterAccount };
}
