import { Eye, EyeOff, LogIn, UserPlus } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { errorMessage, readRetryNotBefore } from './api';
import { RegisteredAccountError, signInWithPassword } from './auth';
import { scheduleDeadline } from './dates';
import type { Profile } from './types';
import { Notice } from './ui';

interface AccountFormProps {
  invite: string;
  expired?: boolean;
  onSuccess: (user: Profile) => void;
  onLocalLogin?: () => void;
}

export function AccountForm({ invite, expired, onSuccess, onLocalLogin }: AccountFormProps) {
  const [register, setRegister] = useState(false);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(expired ? 'Сессия истекла. Войдите снова.' : '');
  const [retryAt, setRetryAt] = useState(0);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!retryAt) return;
    return scheduleDeadline(
      () => retryAt - performance.now(),
      () => setRetryAt(0),
    );
  }, [retryAt]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || performance.now() < retryAt) return;
    const data = new FormData(event.currentTarget);
    const email = String(data.get('email')).trim();
    const password = String(data.get('password'));
    const name = String(data.get('name') ?? '').trim();
    const username = String(data.get('username') ?? '').trim();
    if (!email || !password || (register && (!name || !username))) {
      setMessage('Заполните все поля.');
      return;
    }

    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setMessage('');
    try {
      const user = await signInWithPassword(
        register
          ? { action: 'register', email, password, name, username }
          : { action: 'login', email, password },
        controller.signal,
      );
      if (!controller.signal.aborted) onSuccess(user);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof RegisteredAccountError) {
        setRegister(false);
        setVisible(false);
      }
      const notBefore = readRetryNotBefore(
        error instanceof RegisteredAccountError ? error.cause : error,
      );
      if (notBefore > performance.now()) setRetryAt(notBefore);
      setMessage(errorMessage(error));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function switchForm() {
    setRegister(!register);
    setVisible(false);
    if (!retryAt) setMessage('');
  }

  return (
    <div className="account-layout screen">
      <div className="account-intro">
        <p>Спланируем вечер?</p>
        <div className="account-art" aria-hidden="true">
          <img className="cinema" src="/images/plans-cinema.webp" alt="" width="210" height="210" />
          <img className="places" src="/images/plans-places.webp" alt="" width="210" height="210" />
        </div>
      </div>
      <section className="account-panel panel" aria-labelledby="account-heading">
        <h1 id="account-heading">{register ? 'Регистрация' : 'Вход в «Вместе»'}</h1>
        <p className="subtle">
          {invite
            ? 'После входа откроется комната ' + invite + '.'
            : 'Выбирайте фильмы и места вместе с друзьями.'}
        </p>
        <form className="form" onSubmit={submit} aria-busy={busy} method="post">
          {register && (
            <>
              <label>
                Имя
                <input name="name" autoComplete="name" required disabled={busy} />
              </label>
              <label>
                Никнейм
                <input
                  name="username"
                  autoComplete="nickname"
                  autoCapitalize="none"
                  required
                  disabled={busy}
                />
              </label>
            </>
          )}
          <label>
            Электронная почта
            <input
              name="email"
              type="email"
              autoComplete="username"
              autoCapitalize="none"
              required
              disabled={busy}
            />
          </label>
          <div className="account-password">
            <label>
              Пароль
              <input
                key={register ? 'new' : 'current'}
                type={visible ? 'text' : 'password'}
                name="password"
                autoComplete={register ? 'new-password' : 'current-password'}
                required
                disabled={busy}
              />
            </label>
            <button
              type="button"
              className="icon-button"
              aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'}
              onClick={() => setVisible(!visible)}
            >
              {visible ? <EyeOff size={19} /> : <Eye size={19} />}
            </button>
          </div>
          <Notice>{message}</Notice>
          <button type="submit" className="button primary wide" disabled={busy || retryAt > 0}>
            {register ? <UserPlus size={19} /> : <LogIn size={19} />}
            {busy ? 'Подождите…' : register ? 'Зарегистрироваться' : 'Войти'}
          </button>
        </form>
        <button className="text-button wide" type="button" disabled={busy} onClick={switchForm}>
          {register ? 'Уже есть аккаунт? Войти' : 'Создать аккаунт'}
        </button>
        {onLocalLogin && (
          <button
            className="button secondary wide"
            type="button"
            disabled={busy || retryAt > 0}
            onClick={onLocalLogin}
          >
            Продолжить как dev_user
          </button>
        )}
      </section>
    </div>
  );
}
