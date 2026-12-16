import { readRetryNotBefore, type ServerClock } from './api';
import { waitForDeadline } from './dates';
import { standardRooms } from './standardRooms';

export function createStandardResultsReader() {
  let retryNotBefore = 0;

  return {
    async read(id: string, signal: AbortSignal, readClock: () => ServerClock | undefined) {
      // История и экран комнаты используют одну паузу в пределах сессии.
      await waitForDeadline(() => retryNotBefore - performance.now(), signal);
      signal.throwIfAborted();
      try {
        return await standardRooms.winner(id, signal, readClock());
      } catch (error) {
        retryNotBefore = Math.max(retryNotBefore, readRetryNotBefore(error));
        throw error;
      }
    },
  };
}

export type StandardResultsReader = ReturnType<typeof createStandardResultsReader>;
