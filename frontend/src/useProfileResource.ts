import { useCallback, useRef } from 'react';
import { extendRetryLimit, readRetryNotBefore, type ApiError } from './api';
import { waitForDeadline } from './dates';
import { useResource } from './useResource';

export function useProfileResource<T>(load: (signal: AbortSignal) => Promise<T>, active: boolean) {
  const retryLimit = useRef<ApiError>(undefined);
  const rememberRetryLimit = useCallback((reason: unknown) => {
    retryLimit.current = extendRetryLimit(retryLimit.current, reason);
  }, []);
  const read = useCallback(
    async (signal: AbortSignal) => {
      // Пауза чтения сохраняется между вкладками. Уход прерывает ожидание запроса.
      await waitForDeadline(() => readRetryNotBefore(retryLimit.current) - performance.now(), signal);
      signal.throwIfAborted();
      try {
        return await load(signal);
      } catch (reason) {
        if (!signal.aborted) rememberRetryLimit(reason);
        throw reason;
      }
    },
    [load, rememberRetryLimit],
  );
  return { ...useResource(read, active), retryLimit, rememberRetryLimit };
}
