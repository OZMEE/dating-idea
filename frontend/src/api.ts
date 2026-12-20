import { z } from 'zod';
import { tokenPairSchema } from './contracts';

const API_PREFIX = '/api/v1';
const REQUEST_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MESSAGE = 'Сервер не ответил вовремя. Попробуйте ещё раз.';
const CONNECTION_ERROR_MESSAGE = 'Не удалось связаться с сервером. Проверьте подключение и повторите.';

interface ApiSession {
  token: string;
  refreshToken?: string;
  refreshing?: Promise<void>;
  refreshLimit?: ApiError;
}

let session: ApiSession | undefined;
let sessionScope: { retryClock?: ServerClock } = {};
const expirationListeners = new Set<() => void>();

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAt?: number,
  ) {
    super(message);
  }
}

export interface ContractIssue {
  code: string;
  path: readonly PropertyKey[];
}

export function contractIssues(error: z.ZodError): ContractIssue[] {
  // Сохраняем только код и путь поля. В значении ответа могут быть данные пользователя.
  return error.issues.map(({ code, path }) => ({ code, path }));
}

export class ApiContractError extends Error {
  constructor(
    readonly path: string,
    readonly issues: readonly ContractIssue[] = [],
  ) {
    super('Сервер вернул данные в неожиданном формате.');
    this.name = 'ApiContractError';
  }
}

export function assertResponseIdentity(path: string, expected: string, actual: string) {
  if (actual !== expected) throw new ApiContractError(path);
}

export function writeOutcomeUncertain(error: unknown) {
  return !(error instanceof ApiError) || error.status >= 500 || error.status === 408;
}

export function isRoomUnavailable(error: unknown): error is ApiError {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

export function isTemporaryReadError(error: Error) {
  if (error instanceof ApiContractError) return false;
  return !(error instanceof ApiError) || error.status >= 500 || [408, 429].includes(error.status);
}

export function readRetryDelay(error: unknown, delay: number, now = performance.now()) {
  return Math.max(delay, readRetryNotBefore(error) - now);
}

export function readRetryNotBefore(error: unknown) {
  return error instanceof ApiError ? (error.retryAt ?? 0) : 0;
}

export function extendRetryLimit(current: ApiError | undefined, error: unknown) {
  return error instanceof ApiError && readRetryNotBefore(error) > readRetryNotBefore(current)
    ? error
    : current;
}

// Смена пользователя сбрасывает кэши комнат. Оба токена живут только в памяти вкладки.
export function setAccessToken(token: string, refreshToken?: string) {
  session = token ? { token, refreshToken } : undefined;
  sessionScope = {};
}

export function currentSessionScope(): object {
  return sessionScope;
}

export function assertCurrentSession(scope: object, signal?: AbortSignal) {
  signal?.throwIfAborted();
  // Запоздалый ответ не должен запускать следующий запрос с токеном новой сессии.
  if (scope !== sessionScope) throw new DOMException('Сессия изменилась.', 'AbortError');
}

export function subscribeSessionExpiration(listener: () => void) {
  expirationListeners.add(listener);
  return () => {
    expirationListeners.delete(listener);
  };
}

function expireSession(requestSession: typeof session) {
  // Запоздалый ответ от старой сессии не должен завершать новую.
  if (!requestSession || requestSession !== session) return;
  setAccessToken('');
  for (const listener of expirationListeners) listener();
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Что-то пошло не так. Попробуйте ещё раз.';
}

const errorSchema = z.object({ detail: z.string() });

function retryAt(header: string | null, serverTime: number, receivedAt: number) {
  if (!header) return undefined;
  const value = header.trim();
  const delay = /^\d+$/.test(value) ? Number(value) * 1_000 : Date.parse(value) - serverTime;
  // Retry-After может быть интервалом или датой. После чтения считаем ожидание монотонно.
  return Number.isFinite(delay) ? receivedAt + Math.max(0, delay) : undefined;
}

function apiError(status: number, body: unknown, retryAt?: number) {
  const detail = errorSchema.safeParse(body).data?.detail;
  if (status === 404 && detail === 'Not Found') {
    return new ApiError(status, 'Эта функция пока недоступна на сервере.', retryAt);
  }
  return new ApiError(
    status,
    detail ||
      (status === 422
        ? 'Проверьте введённые данные.'
        : 'Сервис временно недоступен. Попробуйте ещё раз.'),
    retryAt,
  );
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  previousClock?: ServerClock;
}

export async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  options?: RequestOptions,
): Promise<T> {
  return (await requestWithServerClock(path, schema, options)).data;
}

export interface ServerClock {
  time: number;
  receivedAt: number;
}

export function latestServerClock(previous?: ServerClock, incoming?: ServerClock) {
  return incoming && (!previous || incoming.receivedAt >= previous.receivedAt) ? incoming : previous;
}

export function serverNow(clock: ServerClock, monotonicTime = performance.now()) {
  // Отсчитываем интервал от ответа сервера. Перевод часов устройства на него не влияет.
  return clock.time + Math.max(0, monotonicTime - clock.receivedAt);
}

// Запросы входа не должны использовать токен предыдущей сессии или сами запускать обновление.
export async function authRequest<T>(
  path: '/auth/login' | '/auth/register' | '/auth/me' | '/auth/vk' | '/auth/refresh',
  schema: z.ZodType<T>,
  options: RequestOptions,
  token?: string,
) {
  return (await sendRequest(path, schema, options, token)).data;
}

async function renewTokens(active: ApiSession) {
  try {
    const pair = await authRequest('/auth/refresh', tokenPairSchema, {
      method: 'POST',
      body: { refresh_token: active.refreshToken },
    });
    if (active !== session) return;
    // Меняем токены без смены пользователя, чтобы сохранить незавершённые действия в комнате.
    active.token = pair.access_token;
    active.refreshToken = pair.refresh_token;
  } catch (error) {
    if (
      error instanceof ApiContractError ||
      (error instanceof ApiError && [400, 401, 403, 422].includes(error.status))
    ) {
      expireSession(active);
    } else {
      active.refreshLimit = extendRetryLimit(active.refreshLimit, error);
    }
    throw error;
  } finally {
    active.refreshing = undefined;
  }
}

export async function requestWithServerClock<T>(
  path: string,
  schema: z.ZodType<T>,
  options: RequestOptions = {},
): Promise<{ data: T; clock?: ServerClock }> {
  const active = session;
  const scope = sessionScope;
  for (let attempt = 0; ; attempt++) {
    const token = active?.token;
    try {
      return await sendRequest(path, schema, options, token);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401 || !active || active !== session)
        throw error;
      if (!active.refreshToken || attempt > 0) {
        expireSession(active);
        throw error;
      }
      // Несколько параллельных чтений могут получить 401 одновременно. Запоздалый отказ
      // по старому токену использует уже обновлённую пару. Отмена чтения не прерывает общий запрос.
      if (token === active.token) {
        if (active.refreshLimit && readRetryNotBefore(active.refreshLimit) > performance.now()) {
          throw active.refreshLimit;
        }
        active.refreshing ??= renewTokens(active);
        await active.refreshing;
      }
      assertCurrentSession(scope, options.signal);
    }
  }
}

async function sendRequest<T>(
  path: string,
  schema: z.ZodType<T>,
  { method = 'GET', body, signal, previousClock }: RequestOptions,
  token?: string,
): Promise<{ data: T; clock?: ServerClock }> {
  const headers = new Headers();
  const requestScope = sessionScope;
  if (token) headers.set('Authorization', 'Bearer ' + token);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  signal?.throwIfAborted();

  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(API_PREFIX + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
      });
    } catch {
      signal?.throwIfAborted();
      throw new Error(controller.signal.aborted ? REQUEST_TIMEOUT_MESSAGE : CONNECTION_ERROR_MESSAGE);
    }

    signal?.throwIfAborted();

    const time = Date.parse(response.headers.get('Date') ?? '');
    const receivedAt = performance.now();
    const clock = Number.isFinite(time) ? { time, receivedAt } : undefined;
    // У ответа с Retry-After может не быть Date. Для записи берём последние часы той же сессии.
    const retryClock = clock ?? latestServerClock(requestScope.retryClock, previousClock);
    if (clock) requestScope.retryClock = latestServerClock(requestScope.retryClock, clock);
    const retryAfter = response.ok
      ? undefined
      : retryAt(
          response.headers.get('Retry-After'),
          retryClock ? serverNow(retryClock, receivedAt) : Date.now(),
          receivedAt,
        );

    let payload: unknown;
    if (response.status !== 204) {
      try {
        payload = await response.json();
      } catch (error) {
        signal?.throwIfAborted();
        // Код ошибки HTTP уже известен. У успешного ответа уточняем причину сбоя чтения.
        if (response.ok) {
          if (controller.signal.aborted) throw new Error(REQUEST_TIMEOUT_MESSAGE);
          if (error instanceof SyntaxError) {
            throw new ApiContractError(path, [{ code: 'invalid_json', path: [] }]);
          }
          throw new Error(CONNECTION_ERROR_MESSAGE);
        }
      }
    }
    signal?.throwIfAborted();
    if (!response.ok) throw apiError(response.status, payload, retryAfter);
    if (controller.signal.aborted) throw new Error(REQUEST_TIMEOUT_MESSAGE);

    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new ApiContractError(path, contractIssues(parsed.error));
    return { data: parsed.data, clock };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

export function openSocket(path: string) {
  const url = new URL(API_PREFIX + path, location.origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url);
  const requestSession = session;

  socket.addEventListener(
    'open',
    () => {
      // Пока соединение открывалось, сессия могла завершиться или смениться.
      if (requestSession !== session) {
        socket.close();
        return;
      }
      // Токен передаётся первым сообщением протокола.
      socket.send(requestSession?.token ?? '');
    },
    { once: true },
  );
  socket.addEventListener(
    'close',
    (event) => {
      if (event.code === 4401) expireSession(requestSession);
    },
    { once: true },
  );
  return socket;
}
