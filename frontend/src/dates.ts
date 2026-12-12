import { z } from 'zod';

const explicitTimeZone = /(?:Z|[+-]\d{2}:\d{2})$/;

// SQLite может вернуть UTC без суффикса. Нормализуем дату до отображения и сортировки.
export const utcDateTimeSchema = z.iso
  .datetime({ local: true, offset: true })
  .transform((value) => (explicitTimeZone.test(value) ? value : value + 'Z'))
  .refine((value) => Number.isFinite(Date.parse(value)))
  .transform((value) => new Date(value).toISOString());

export interface DeviceClock {
  wallTime: number;
  measuredAt: number;
}

export function deviceClock(): DeviceClock {
  // При отсутствии Date берём оценку по часам устройства и дальше считаем время монотонно.
  return { wallTime: Date.now(), measuredAt: performance.now() };
}

export function estimatedTimeRemaining(deadline: string, clock: DeviceClock, now = performance.now()) {
  return Date.parse(deadline) - clock.wallTime - Math.max(0, now - clock.measuredAt);
}

export function scheduleDeadline(timeRemaining: () => number, onDeadline: () => void) {
  let timer: ReturnType<typeof setTimeout>;

  function check() {
    const remaining = timeRemaining();
    if (remaining <= 0) {
      onDeadline();
    } else {
      // Длинные интервалы разбиваем, поскольку задержка браузерного таймера ограничена.
      timer = setTimeout(check, Math.min(remaining, 2_147_483_647));
    }
  }

  check();
  return () => clearTimeout(timer);
}

export async function waitForDeadline(timeRemaining: () => number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (timeRemaining() <= 0) return;
  await new Promise<void>((resolve, reject) => {
    function onAbort() {
      cancel();
      reject(signal.reason);
    }
    signal.addEventListener('abort', onAbort, { once: true });
    const cancel = scheduleDeadline(timeRemaining, () => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
  signal.throwIfAborted();
}
