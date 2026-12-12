import { z } from 'zod';
import { ApiContractError, assertResponseIdentity, request } from './api';
import { tastesSchema, wishSchema } from './contracts';
import type { Wish } from './types';

const wishlist = '/game/profile/wishlist';
const wishlistSchema = z.array(wishSchema);

export const profileApi = {
  wishlist: (signal: AbortSignal): Promise<Wish[]> => request(wishlist, wishlistSchema, { signal }),
  tastes: (signal: AbortSignal) => request('/game/profile/tastes', tastesSchema, { signal }),
  async markWatched(cardId: string, watched: boolean) {
    const path = wishlist + '/' + encodeURIComponent(cardId);
    const saved = await request(path, wishSchema, {
      method: 'PATCH',
      body: { watched },
    });
    assertResponseIdentity(path, cardId, saved.card.id);
    if (saved.watched !== watched) throw new ApiContractError(path);
    return saved;
  },
};
