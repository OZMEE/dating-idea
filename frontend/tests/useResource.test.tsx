import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ApiError } from '../src/api';
import { useResource } from '../src/useResource';
import { deferred } from './deferred';

it('keeps the saved value when a read started before the save arrives late', async () => {
  const obsolete = deferred<string>();
  const refreshed = deferred<string>();
  const load = vi
    .fn<(signal: AbortSignal) => Promise<string>>()
    .mockResolvedValueOnce('Старое значение')
    .mockReturnValueOnce(obsolete.promise)
    .mockReturnValueOnce(refreshed.promise);

  function Probe() {
    const { data, reload, updateAndReload } = useResource(load);
    return (
      <>
        <output>{data}</output>
        <button onClick={reload}>Обновить</button>
        <button onClick={() => updateAndReload(() => 'Сохранённое значение')}>Сохранить</button>
      </>
    );
  }

  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Probe />));
    const [reload, save] = container.querySelectorAll('button');
    await act(async () => reload.click());
    const [obsoleteSignal] = load.mock.calls[1];
    await act(async () => {
      save.click();
      expect(obsoleteSignal.aborted).toBe(true);
      obsolete.resolve('Опоздавший ответ');
    });
    expect(container.querySelector('output')?.textContent).toBe('Сохранённое значение');
    await act(async () => refreshed.resolve('Значение с сервера'));
    expect(container.querySelector('output')?.textContent).toBe('Значение с сервера');
  } finally {
    await act(async () => root.unmount());
  }
});

it('preserves the original HTTP error for the subscriber', async () => {
  const failure = new ApiError(404, 'Ресурс не найден.');
  const load = vi.fn().mockRejectedValue(failure);
  const observed = vi.fn();
  function Probe() {
    const { error } = useResource(load);
    observed(error);
    return null;
  }

  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<Probe />));
    expect(observed.mock.lastCall?.[0]).toBe(failure);
  } finally {
    await act(async () => root.unmount());
  }
});
