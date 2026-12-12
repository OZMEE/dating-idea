import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { isTemporaryReadError, readRetryDelay } from './api';
import { scheduleDeadline } from './dates';

const RETRY_DELAYS_MS = [1_000, 2_000, 4_000];

interface ReadRetryOptions {
  error?: Error;
  resetOnSuccessOrExit?: boolean;
  retryInitialRead?: boolean;
  recoveryDelay?: number;
  retryNotBefore?: RefObject<number>;
}

export function useReadRetry(
  reload: () => void,
  { error, resetOnSuccessOrExit, retryInitialRead, recoveryDelay, retryNotBefore }: ReadRetryOptions,
) {
  const nextAttempt = useRef<number | undefined>(undefined);
  const reset = useCallback(() => {
    nextAttempt.current = undefined;
  }, []);
  const start = useCallback(() => {
    nextAttempt.current = 0;
    reload();
  }, [reload]);

  useEffect(() => {
    if (resetOnSuccessOrExit) reset();
  }, [reset, resetOnSuccessOrExit]);

  useEffect(() => {
    const attempt = nextAttempt.current ?? (retryInitialRead ? 0 : undefined);
    if (!error || attempt === undefined || !isTemporaryReadError(error)) return;
    // После быстрых повторов вызывающий экран может продолжить сверку с меньшей частотой.
    const delay = RETRY_DELAYS_MS[attempt] ?? recoveryDelay;
    if (delay === undefined) return;
    const now = performance.now();
    const deadline = now + readRetryDelay(error, delay, now);
    return scheduleDeadline(
      () => Math.max(deadline, retryNotBefore?.current ?? 0) - performance.now(),
      () => {
        nextAttempt.current = Math.min(attempt + 1, RETRY_DELAYS_MS.length);
        reload();
      },
    );
  }, [error, recoveryDelay, reload, retryInitialRead, retryNotBefore]);

  return { start, reset };
}
