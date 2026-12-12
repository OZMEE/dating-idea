import { useEffect, useState } from 'react';
import { errorMessage, readRetryNotBefore, subscribeSessionExpiration } from './api';
import { authMode, signIn } from './auth';
import { scheduleDeadline } from './dates';
import type { Profile } from './types';
import { vkProfile } from './vk';

export type Session =
  | { status: 'loading' }
  | { status: 'external' }
  | { status: 'error'; message: string }
  | { status: 'expired' }
  | { status: 'ready'; user: Profile };

export function useSession() {
  const [session, setSession] = useState<Session>(() => ({
    status: authMode === 'external' ? 'external' : 'loading',
  }));
  const [attempt, setAttempt] = useState(0);
  const [retryAt, setRetryAt] = useState(0);

  useEffect(() => {
    if (authMode === 'external') return;
    const controller = new AbortController();
    const { signal } = controller;
    const unsubscribe = subscribeSessionExpiration(() => {
      controller.abort();
      setSession({ status: 'expired' });
    });
    const signingIn = signIn(signal);
    const displayProfile = authMode === 'vk' ? vkProfile(signal).catch(() => undefined) : undefined;
    void signingIn
      .then(async (user) => {
        if (signal.aborted) return;
        setSession({ status: 'ready', user });
        // Информация из Bridge только дополняет профиль после подтверждения личности сервером.
        const display = await displayProfile;
        if (!display || signal.aborted) return;
        setSession((current) =>
          current.status === 'ready' && current.user.id === user.id
            ? {
                status: 'ready',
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
        setSession({ status: 'error', message: errorMessage(error) });
      });
    return () => {
      controller.abort();
      unsubscribe();
    };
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
    // Вход повторяется по действию пользователя. Запрос, получивший 401, автоматически не повторяем.
    if (session.status === 'loading' || performance.now() < retryAt) return;
    setSession({ status: 'loading' });
    setAttempt((value) => value + 1);
  }

  return { session, retry, retryBlocked: retryAt > 0 };
}
