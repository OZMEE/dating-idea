import { useEffect, useState } from 'react';
import { ApiError, readRetryNotBefore, writeOutcomeUncertain } from './api';
import { profileApi } from './profileApi';
import type { Wish } from './types';
import { useProfileResource } from './useProfileResource';
import { useRoomAction, type RoomActionResult } from './useRoomAction';

export type WishlistToggleResult = RoomActionResult | { status: 'unconfirmed' };

export function useWishlist(active: boolean) {
  const { data, status, error, reload, updateAndReload, retryLimit, rememberRetryLimit } =
    useProfileResource(profileApi.wishlist, active);
  const { pending, error: saveError, run, clearError } = useRoomAction<'watched'>();
  const [verification, setVerification] = useState<{ cardId: string; expected: boolean | 'removed' }>();

  useEffect(() => {
    if (status !== 'ready' || !verification) return;
    const item = data.find(({ card }) => card.id === verification.cardId);
    const confirmed =
      verification.expected === 'removed' ? !item : item?.watched === verification.expected;
    if (confirmed) {
      clearError('watched');
    }
    setVerification(undefined);
  }, [clearError, data, status, verification]);

  async function toggle(item: Wish): Promise<WishlistToggleResult> {
    if (!active || status === 'loading' || verification) return { status: 'skipped' };
    // Сохранение живёт вместе с данными вишлиста, поэтому смена вкладки не снимает блокировку.
    let needsCheck = false;
    const result = await run('watched', async () => {
      const limit = retryLimit.current;
      if (limit && readRetryNotBefore(limit) > performance.now()) throw limit;
      const { id } = item.card;
      const watched = !item.watched;
      const saved = await profileApi.markWatched(id, watched).catch((reason: unknown) => {
        rememberRetryLimit(reason);
        needsCheck = writeOutcomeUncertain(reason);
        if (needsCheck || (reason instanceof ApiError && reason.status === 404)) {
          // После потери ответа сверяем отметку. При 404 уточняем, осталась ли карточка в списке.
          setVerification({ cardId: id, expected: needsCheck ? watched : 'removed' });
          reload();
        }
        throw reason;
      });
      updateAndReload((items) => items?.map((wish) => (wish.card.id === saved.card.id ? saved : wish)));
    });
    return needsCheck ? { status: 'unconfirmed' } : result;
  }

  return {
    data,
    error,
    reload,
    refreshing: status === 'loading',
    // Пока список не удалось сверить, сохраняем блокировку и предлагаем повторить чтение.
    saving: Boolean(pending || verification),
    saveError,
    toggle,
  };
}
