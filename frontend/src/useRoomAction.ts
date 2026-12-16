import { useCallback, useRef, useState } from 'react';
import { errorMessage } from './api';

export type RoomActionResult =
  { status: 'succeeded' } | { status: 'failed'; error: unknown } | { status: 'skipped' };

export function useRoomAction<Action extends string>(scope = '') {
  const active = useRef<{ scope: string; action: Action }>(undefined);
  const [pending, setPending] = useState<typeof active.current>();
  const [failure, setFailure] = useState<{ scope: string; action: Action; message: string }>();
  const clearError = useCallback(
    (action?: Action) => {
      setFailure((current) =>
        current?.scope === scope && (!action || current.action === action) ? undefined : current,
      );
    },
    [scope],
  );

  const run = useCallback(
    async (action: Action, operation: () => Promise<void>): Promise<RoomActionResult> => {
      // Синхронная блокировка останавливает повторную отправку до того, как React отключит элементы управления.
      if (active.current?.scope === scope) return { status: 'skipped' };
      const request = { scope, action };
      active.current = request;
      setFailure(undefined);
      setPending(request);
      try {
        await operation();
        return { status: 'succeeded' };
      } catch (reason) {
        if (active.current === request) setFailure({ scope, action, message: errorMessage(reason) });
        return { status: 'failed', error: reason };
      } finally {
        // Запоздалое завершение не меняет блокировку следующего раунда.
        if (active.current === request) {
          active.current = undefined;
          setPending(undefined);
        }
      }
    },
    [scope],
  );

  return {
    pending: pending?.scope === scope ? pending.action : undefined,
    error: failure?.scope === scope ? failure.message : '',
    run,
    clearError,
  };
}
