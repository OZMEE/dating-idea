import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from './api';

type ResourceState<T> =
  | { status: 'idle'; data?: never; error?: never }
  | { status: 'loading'; data?: T; error?: never }
  | { status: 'ready'; data: T; error?: never }
  | { status: 'error'; data?: T; error: Error };

export function useResource<T, ReadOptions = void>(
  load: (signal: AbortSignal, options?: ReadOptions) => Promise<T>,
  active = true,
  initialOptions?: NoInfer<ReadOptions>,
) {
  const [state, setState] = useState<ResourceState<T>>({ status: 'idle' });
  const [request, setRequest] = useState(() => ({ options: initialOptions }));
  const currentLoad = useRef<AbortController | null>(null);

  const refresh = useCallback(
    (update?: (data: T | undefined) => T | undefined, options?: ReadOptions) => {
      // Старое чтение отменяем сразу, чтобы оно не перезаписало уже подтверждённое сервером изменение.
      currentLoad.current?.abort();
      setState((current) => ({
        status: 'loading',
        data: update ? update(current.data) : current.data,
      }));
      setRequest({ options });
    },
    [],
  );
  const reload = useCallback(() => refresh(), [refresh]);
  const reloadWith = useCallback((options: ReadOptions) => refresh(undefined, options), [refresh]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    currentLoad.current = controller;
    setState((current) => ({ status: 'loading', data: current.data }));
    const reading =
      request.options === undefined ? load(controller.signal) : load(controller.signal, request.options);
    void reading
      .then((result) => {
        if (!controller.signal.aborted) setState({ status: 'ready', data: result });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        // Сохраняем исходную ошибку, чтобы экран мог проверить код ответа.
        const error = reason instanceof Error ? reason : new Error(errorMessage(reason));
        setState((current) => ({ ...current, status: 'error', error }));
      });
    return () => {
      controller.abort();
      if (currentLoad.current === controller) currentLoad.current = null;
    };
  }, [load, active, request]);

  return { ...state, reload, reloadWith, updateAndReload: refresh };
}
