import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { writeOutcomeUncertain } from './api';
import type { StandardCards } from './standardRoomBoard';
import type { StandardVote } from './standardRooms';
import type { Vote } from './types';
import type { RoomActionResult } from './useRoomAction';

export type VoteSelection =
  { kind: 'swipe'; cardId: string; value: Vote } | { kind: 'battle'; cardId: string; round: number };

export interface PendingVote {
  scope: string;
  selection: VoteSelection;
  status: 'sending' | 'retrying' | 'unconfirmed' | 'confirmed';
}

interface VoteRequest<Context> {
  selection: VoteSelection;
  retry?: boolean;
  run: (write: (context: Context) => Promise<void>) => Promise<RoomActionResult>;
  write: (context: Context) => Promise<'written' | 'verified' | 'skipped'>;
}

function reconcileStandardVotes(
  previous: StandardCards['votes'] | undefined,
  { options, votes }: StandardCards,
) {
  if (!previous || !options.some(({ id }) => previous.has(id) && !votes.has(id))) return votes;

  // При неполном /me сохраняем порядок известных свайпов. Новые ставим в начало,
  // а для изменённых берём выбор сервера. Удалённые варианты из кэша не возвращаем.
  const available = new Set(options.map(({ id }) => id));
  const merged = new Map<string, StandardVote>();
  for (const [id, choice] of votes) {
    if (!previous.has(id)) merged.set(id, choice);
  }
  for (const [id, choice] of previous) {
    if (votes.has(id) || available.has(id)) merged.set(id, votes.get(id) ?? choice);
  }
  return merged;
}

function createVoteStore() {
  const records = new Map<string, PendingVote>();
  const listeners = new Map<string, Set<() => void>>();
  const confirmedSwipes = new Map<string, { cards: Set<string>; superlikeUsed: boolean }>();
  const standardVotes = new Map<string, StandardCards['votes']>();
  const confirmedBattles = new Map<string, Map<number, string>>();
  return {
    get: (key: string) => records.get(key),
    getConfirmedSwipes: (key: string) => confirmedSwipes.get(key),
    hasStandardVote: (key: string, id: string) => standardVotes.get(key)?.has(id),
    forgetStandardVotes: (key: string) => standardVotes.delete(key),
    rememberStandardChoice(key: string, id: string, choice: StandardVote) {
      // PATCH уже принят. Следующий /me может ещё не содержать новый голос.
      const latest = new Map<string, StandardVote>([[id, choice]]);
      standardVotes.get(key)?.forEach((value, otherId) => {
        if (otherId !== id) latest.set(otherId, value);
      });
      standardVotes.set(key, latest);
    },
    rememberStandardVotes(key: string, cards: StandardCards) {
      const confirmed = reconcileStandardVotes(standardVotes.get(key), cards);
      standardVotes.set(key, confirmed);
      return confirmed;
    },
    getBattleChoice: (key: string, round: number) => confirmedBattles.get(key)?.get(round),
    rememberBattleChoice(key: string, round: number, cardId: string) {
      const rounds = confirmedBattles.get(key) ?? new Map<number, string>();
      rounds.set(round, cardId);
      confirmedBattles.set(key, rounds);
    },
    rememberSwipes(key: string, cardIds: Iterable<string>, superlikeUsed = false): ReadonlySet<string> {
      const saved = confirmedSwipes.get(key) ?? { cards: new Set<string>(), superlikeUsed: false };
      // В игровом режиме достаточно знать, какие карточки уже прошли и потрачен ли суперлайк.
      for (const cardId of cardIds) saved.cards.add(cardId);
      if (superlikeUsed) saved.superlikeUsed = true;
      if (saved.cards.size || saved.superlikeUsed) confirmedSwipes.set(key, saved);
      return saved.cards;
    },
    publish(key: string, vote?: PendingVote) {
      const subscribed = listeners.get(key);
      // Эта запись уведомляет открытый экран о результате, не блокируя следующую карточку после обработки.
      if (vote && (vote.status !== 'confirmed' || subscribed?.size)) records.set(key, vote);
      else if (!records.delete(key)) return;
      subscribed?.forEach((listener) => listener());
    },
    subscribe(key: string, listener: () => void) {
      const subscribed = listeners.get(key) ?? new Set();
      listeners.set(key, subscribed);
      subscribed.add(listener);
      return () => {
        subscribed.delete(listener);
        if (subscribed.size > 0) return;
        listeners.delete(key);
        if (records.get(key)?.status === 'confirmed') records.delete(key);
      };
    },
  };
}

const VoteStoreContext = createContext<ReturnType<typeof createVoteStore> | null>(null);

export function VoteStoreProvider({ children }: { children: ReactNode }) {
  // Записи голосов переживают переходы между комнатами в пределах сессии пользователя.
  const [store] = useState(createVoteStore);
  return <VoteStoreContext.Provider value={store}>{children}</VoteStoreContext.Provider>;
}

function isSameSelection(previous: VoteSelection, next: VoteSelection) {
  if (previous.cardId !== next.cardId) return false;
  return previous.kind === 'swipe'
    ? next.kind === 'swipe' && next.value === previous.value
    : next.kind === 'battle' && next.round === previous.round;
}

export function usePendingVote(kind: 'standard' | 'game', roomId: string, scope = '') {
  const sessionStore = useContext(VoteStoreContext);
  const [store] = useState(() => sessionStore ?? createVoteStore());
  const key = JSON.stringify([kind, roomId]);
  const subscribe = useCallback((listener: () => void) => store.subscribe(key, listener), [key, store]);
  const observed = useSyncExternalStore(subscribe, () => store.get(key));
  const pendingVote = observed?.scope === scope ? observed : undefined;
  const confirmedSwipes = store.getConfirmedSwipes(key);
  useEffect(() => {
    // При смене раунда убираем старую запись. Ответ завершившегося позже запроса её не восстановит.
    const previous = store.get(key);
    if (previous && previous.scope !== scope) store.publish(key);
  }, [key, scope, store]);
  const acknowledge = useCallback(
    (observed: PendingVote) => {
      // Обновление экрана может относиться к предыдущему состоянию записи.
      if (store.get(key) === observed) store.publish(key);
    },
    [key, store],
  );
  const rememberStandardVotes = useCallback(
    (cards: StandardCards) => store.rememberStandardVotes(key, cards),
    [key, store],
  );
  const forgetStandardVotes = useCallback(() => store.forgetStandardVotes(key), [key, store]);
  const rememberBattleChoice = useCallback(
    (round: number, cardId: string) => store.rememberBattleChoice(key, round, cardId),
    [key, store],
  );
  const rememberUsedSuperlike = useCallback(() => {
    store.rememberSwipes(key, [], true);
  }, [key, store]);

  async function submit<Context>({
    selection,
    retry,
    run,
    write,
  }: VoteRequest<Context>): Promise<RoomActionResult> {
    // Известный голос закрывает карточку. Явный повтор того же запроса может уточнить неизвестный исход.
    if (!retry && selection.kind === 'swipe') {
      const confirmed = store.getConfirmedSwipes(key);
      if (
        store.hasStandardVote(key, selection.cardId) ||
        confirmed?.cards.has(selection.cardId) ||
        (confirmed?.superlikeUsed && selection.value === 'superlike')
      ) {
        return { status: 'skipped' };
      }
    }
    if (
      !retry &&
      selection.kind === 'battle' &&
      store.getBattleChoice(key, selection.round) !== undefined
    ) {
      return { status: 'skipped' };
    }
    const stored = store.get(key);
    const previous = stored?.scope === scope ? stored : undefined;
    const sameVote =
      previous?.status === 'unconfirmed' && isSameSelection(previous.selection, selection);
    if (retry ? !sameVote : previous) return { status: 'skipped' };
    let outcome: Awaited<ReturnType<typeof write>> = 'skipped';
    const result = await run(async (context) => {
      const request: PendingVote = { scope, selection, status: retry ? 'retrying' : 'sending' };
      store.publish(key, request);
      try {
        outcome = await write(context);
      } catch (reason) {
        // Если первый результат неизвестен, даже отказ на повтор ещё не объясняет исход первой записи.
        if (store.get(key) === request) {
          store.publish(
            key,
            previous || writeOutcomeUncertain(reason)
              ? { ...request, status: 'unconfirmed' }
              : undefined,
          );
        }
        throw reason;
      }
      // Запись может завершиться после выхода или смены раунда. Подтверждение хранится отдельно от статуса запроса.
      if (outcome !== 'skipped') {
        if (selection.kind === 'swipe') {
          const { cardId, value } = selection;
          if (kind === 'standard' && (value === 'like' || value === 'pass')) {
            store.rememberStandardChoice(key, cardId, value);
          } else {
            store.rememberSwipes(key, [cardId], value === 'superlike');
          }
        } else {
          store.rememberBattleChoice(key, selection.round, selection.cardId);
        }
      }
      if (store.get(key) === request) {
        // Дедлайн может наступить во время сверки. Прерванный повтор сохраняет исходный голос для проверки.
        store.publish(key, outcome === 'skipped' ? previous : { ...request, status: 'confirmed' });
      }
    });
    return result.status === 'succeeded' && outcome === 'skipped' ? { status: 'skipped' } : result;
  }

  return {
    pendingVote,
    confirmedSwipes,
    getBattleChoice: (round: number) => store.getBattleChoice(key, round),
    rememberBattleChoice,
    rememberUsedSuperlike,
    acknowledge,
    rememberStandardVotes,
    forgetStandardVotes,
    submit,
  };
}
