import {
  ApiContractError,
  assertCurrentSession,
  currentSessionScope,
  isRoomUnavailable,
  readRetryNotBefore,
  writeOutcomeUncertain,
} from './api';

type Observation = 'found' | 'missing' | 'unavailable';

export class UnconfirmedWriteError extends Error {
  constructor(
    readonly observation: Observation,
    message: string,
  ) {
    super(message);
  }
}

interface WriteRequest<T> {
  scope: string;
  key: string;
  signal?: AbortSignal;
  startNew?: boolean;
  write: () => Promise<T>;
  findMatch: () => Promise<boolean>;
}

interface VerificationState {
  pendingVerification: Map<string, string>;
  activeScopes: Set<string>;
  retryLimits: Map<string, { retryAt: number; error: unknown }>;
}

export function createWriteVerifier(messages: Record<Observation, string>) {
  const states = new WeakMap<object, VerificationState>();

  function stateFor(session: object): VerificationState {
    const known = states.get(session);
    if (known) return known;
    const state: VerificationState = {
      pendingVerification: new Map(),
      activeScopes: new Set(),
      retryLimits: new Map(),
    };
    states.set(session, state);
    return state;
  }

  async function submit<T>({
    scope,
    key,
    signal,
    startNew,
    write,
    findMatch,
  }: WriteRequest<T>): Promise<T> {
    const session = currentSessionScope();
    const { pendingVerification, activeScopes, retryLimits } = stateFor(session);
    if (activeScopes.has(scope)) throw new Error('Дождитесь завершения текущего запроса.');

    function checkSession() {
      assertCurrentSession(session, signal);
    }

    checkSession();

    function cannotVerify() {
      return new UnconfirmedWriteError(
        'unavailable',
        (pendingVerification.get(key) ?? '') + messages.unavailable,
      );
    }

    function rememberRetryLimit(error: unknown) {
      const retryAt = readRetryNotBefore(error);
      if (retryAt <= performance.now()) return false;
      retryLimits.set(scope, { retryAt, error });
      return true;
    }

    // Пауза относится к ресурсу целиком. Правка черновика не открывает запись или сверку раньше срока.
    const limit = retryLimits.get(scope);
    if (limit && limit.retryAt > performance.now()) {
      throw pendingVerification.has(key) ? cannotVerify() : limit.error;
    }
    retryLimits.delete(scope);
    activeScopes.add(scope);
    try {
      // Обычное нажатие проверяет прежнюю запись. Отдельная кнопка начинает независимую операцию.
      if (startNew || !pendingVerification.has(key)) {
        try {
          const result = await write();
          checkSession();
          pendingVerification.delete(key);
          return result;
        } catch (error) {
          const limited = rememberRetryLimit(error);
          if (!writeOutcomeUncertain(error)) throw error;
          // После потери ответа запись может завершиться позже. Повторный запуск только проверяет список.
          pendingVerification.set(key, error instanceof ApiContractError ? error.message + ' ' : '');
          if (limited) {
            checkSession();
            throw cannotVerify();
          }
        }
      }

      checkSession();
      let observation: Observation;
      try {
        observation = (await findMatch()) ? 'found' : 'missing';
      } catch (error) {
        checkSession();
        if (isRoomUnavailable(error)) throw error;
        rememberRetryLimit(error);
        observation = 'unavailable';
      }
      checkSession();
      const contractMessage = pendingVerification.get(key) ?? '';
      throw new UnconfirmedWriteError(observation, contractMessage + messages[observation]);
    } finally {
      activeScopes.delete(scope);
    }
  }

  return {
    submit,
    needsVerification: (key: string) =>
      states.get(currentSessionScope())?.pendingVerification.has(key) ?? false,
  };
}
