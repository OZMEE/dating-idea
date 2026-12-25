import { Heart, History, X } from 'lucide-react';
import { useState } from 'react';
import type { StandardCards } from './standardRoomBoard';
import type { StandardVote } from './standardRooms';
import { CloseButton, Dialog, Notice } from './ui';
import { useResource } from './useResource';

const filters = [
  { value: 'all', label: 'Все' },
  { value: 'like', label: 'Лайки' },
  { value: 'pass', label: 'Пропуски' },
] as const;

type SwipeFilter = 'all' | StandardVote;

function SwipeList({
  options,
  votes,
  filter,
  onFilter,
}: StandardCards & { filter: SwipeFilter; onFilter: (filter: SwipeFilter) => void }) {
  if (!votes.size) {
    return <p className="subtle swipe-history-empty">Вы ещё не голосовали в этой комнате.</p>;
  }

  // Сопоставляем по ID, поскольку варианты с одинаковыми названиями могут иметь разные голоса.
  const cards = new Map(options.map((card) => [card.id, card]));
  const entries = Array.from(votes);
  const likes = entries.filter(([, vote]) => vote === 'like').length;
  const counts = { all: votes.size, like: likes, pass: votes.size - likes };
  const visible = filter === 'all' ? entries : entries.filter(([, vote]) => vote === filter);

  return (
    <>
      <div className="swipe-history-filters" role="group" aria-label="Фильтр свайпов">
        {filters.map(({ value, label }) => (
          <button
            type="button"
            key={value}
            aria-pressed={filter === value}
            onClick={() => onFilter(value)}
          >
            {label} <span>{counts[value]}</span>
          </button>
        ))}
      </div>
      {visible.length ? (
        <ul key={filter} className="swipe-history-list" aria-label="Ваши голоса" tabIndex={0}>
          {visible.map(([id, vote]) => {
            const card = cards.get(id);
            const liked = vote === 'like';
            return (
              <li key={id}>
                <div>
                  <strong>{card?.title ?? 'Вариант недоступен'}</strong>
                  {card?.description && <p className="subtle">{card.description}</p>}
                </div>
                <span className={'swipe-choice ' + vote}>
                  {liked ? <Heart size={15} fill="currentColor" /> : <X size={16} />}
                  {liked ? 'Лайк' : 'Пропуск'}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="subtle swipe-history-empty" role="status">
          {filter === 'like' ? 'Нет лайков.' : 'Нет пропусков.'}
        </p>
      )}
    </>
  );
}

export function SwipeHistoryDialog({
  current,
  load,
  onClose,
}: {
  current?: StandardCards;
  load: (signal: AbortSignal) => Promise<StandardCards>;
  onClose: () => void;
}) {
  // При завершении голосования список временно заменяется загрузкой. Фильтр живёт до закрытия окна.
  const [filter, setFilter] = useState<SwipeFilter>('all');
  // Открытая комната уже получила /me и /options при загрузке колоды.
  const history = useResource(load, !current);
  const data = current ?? history.data;
  return (
    <Dialog title="Мои свайпы" variant="swipe-history" onClose={onClose}>
      <CloseButton onClose={onClose} />
      <h2>
        <History size={24} /> Мои свайпы
      </h2>
      {data ? (
        <SwipeList {...data} filter={filter} onFilter={setFilter} />
      ) : history.error ? (
        <div className="swipe-history-error">
          <Notice>{history.error.message}</Notice>
          <button type="button" className="button secondary" onClick={history.reload}>
            Повторить
          </button>
        </div>
      ) : (
        <p role="status" className="subtle swipe-history-empty">
          Загружаем свайпы…
        </p>
      )}
    </Dialog>
  );
}
