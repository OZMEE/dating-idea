import {
  Bookmark,
  CalendarDays,
  ChartNoAxesColumn,
  Check,
  Clock3,
  ExternalLink,
  UsersRound,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AuthMethod } from './auth';
import { Avatar, CardImage, CardMeta, dateLabel, Empty, ModeIcon, modeLabel, Notice } from './ui';
import type { Mode, Profile, RoomSummary, Tastes, Wish } from './types';
import type { HistoryWinner } from './useHistoryWinners';
import type { WishlistToggleResult } from './useWishlist';

function resultLabel(room: RoomSummary, winner: HistoryWinner | undefined) {
  if (winner === 'unavailable') return 'Итог пока недоступен';
  if (winner) return 'Победитель · ' + winner.title;
  if (winner === null) return 'Вариант не выбран';
  return room.mode ? modeLabel[room.mode] : 'Загружаем итог…';
}

export function History({
  rooms,
  results,
  busy = false,
  openRoom,
  retryResults,
}: {
  rooms: RoomSummary[];
  results: ReadonlyMap<string, HistoryWinner>;
  busy?: boolean;
  openRoom: (id: string) => void;
  retryResults: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const sorted = rooms
    .filter((room) => room.status === 'finished')
    .sort((a, b) => (b.finished_at || b.created_at).localeCompare(a.finished_at || a.created_at));
  const entries = sorted.map((room) => ({
    room,
    winner: room.winner === undefined ? results.get(room.id) : room.winner,
  }));
  return (
    <>
      <header className="page-heading">
        <h1 ref={heading} tabIndex={-1}>
          История
        </h1>
        <p>Завершённые комнаты и выбор компании.</p>
      </header>
      {busy && (
        <p className="connection" role="status">
          Открываем комнату…
        </p>
      )}
      {entries.some(({ winner }) => winner === 'unavailable') && (
        <button
          className="button secondary"
          onClick={(event) => {
            // На время загрузки кнопка исчезает. Переносим фокус, только если он был на ней.
            if (document.activeElement === event.currentTarget)
              heading.current?.focus({ preventScroll: true });
            retryResults();
          }}
        >
          Повторить загрузку итогов
        </button>
      )}
      {entries.length ? (
        <div className="history-list">
          {entries.map(({ room, winner }) => (
            <button
              type="button"
              className="history-row panel"
              key={room.id}
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) openRoom(room.id);
              }}
            >
              <span className={'section-icon ' + (room.mode ?? '')}>
                <ModeIcon mode={room.mode} />
              </span>
              <span className="history-info">
                <strong>{room.title}</strong>
                <span>{resultLabel(room, winner)}</span>
              </span>
              <span className="history-meta">
                <span>
                  <CalendarDays size={16} />
                  {room.finished_at
                    ? dateLabel(room.finished_at)
                    : 'Создана ' + dateLabel(room.created_at)}
                </span>
                {room.participant_count !== null && (
                  <span>
                    <UsersRound size={16} />
                    {room.participant_count}
                  </span>
                )}
              </span>
              <span className="badge">{room.reason === 'match' ? 'Мэтч' : 'Завершена'}</span>
            </button>
          ))}
        </div>
      ) : (
        <Empty icon={<Clock3 size={27} />} title="Завершённых комнат пока нет">
          Здесь появятся результаты ваших голосований.
        </Empty>
      )}
    </>
  );
}

export function Wishlist({
  items,
  saving,
  refreshing,
  error,
  onToggle,
}: {
  items: Wish[];
  saving: boolean;
  refreshing: boolean;
  error: string;
  onToggle: (wish: Wish) => Promise<WishlistToggleResult>;
}) {
  const [filter, setFilter] = useState<'all' | 'pending' | 'watched'>('all');
  const [announcement, setAnnouncement] = useState('');
  const [pendingAnnouncement, setPendingAnnouncement] = useState<{ cardId: string; watched: boolean }>();
  const toggleUnavailable = saving || refreshing;
  const activeFilter = useRef<HTMLButtonElement>(null);
  const focusedCard = useRef<string | undefined>(undefined);
  const visible = useMemo(
    () => items.filter((item) => filter === 'all' || item.watched === (filter === 'watched')),
    [filter, items],
  );

  useLayoutEffect(() => {
    // Учитываем только фокус, который был внутри исчезнувшей карточки.
    if (focusedCard.current && !visible.some(({ card }) => card.id === focusedCard.current)) {
      focusedCard.current = undefined;
      if (document.activeElement === document.body) activeFilter.current?.focus();
    }
  }, [visible]);

  useEffect(() => {
    if (saving || refreshing || !pendingAnnouncement) return;
    const item = items.find(({ card }) => card.id === pendingAnnouncement.cardId);
    setPendingAnnouncement(undefined);
    // Озвучиваем состояние, которое осталось в списке после сверки с сервером.
    if (item?.watched === pendingAnnouncement.watched) {
      const section = item.watched ? 'Готово' : 'В планах';
      setAnnouncement(`«${item.card.title}» перемещён в раздел «${section}».`);
    }
  }, [items, pendingAnnouncement, refreshing, saving]);

  async function toggle(wish: Wish) {
    if (toggleUnavailable) return;
    setAnnouncement('');
    setPendingAnnouncement(undefined);
    const result = await onToggle(wish);
    if (result.status === 'succeeded' || result.status === 'unconfirmed') {
      setPendingAnnouncement({ cardId: wish.card.id, watched: !wish.watched });
    }
  }

  return (
    <>
      <header className="page-heading">
        <h1 tabIndex={-1}>Вишлист</h1>
        <p>Варианты, которым вы поставили лайк или суперлайк.</p>
      </header>
      <div className="segmented" role="group" aria-label="Фильтр вишлиста">
        <button
          ref={filter === 'all' ? activeFilter : undefined}
          aria-pressed={filter === 'all'}
          onClick={() => setFilter('all')}
        >
          Все
        </button>
        <button
          ref={filter === 'pending' ? activeFilter : undefined}
          aria-pressed={filter === 'pending'}
          onClick={() => setFilter('pending')}
        >
          В планах
        </button>
        <button
          ref={filter === 'watched' ? activeFilter : undefined}
          aria-pressed={filter === 'watched'}
          onClick={() => setFilter('watched')}
        >
          Готово
        </button>
      </div>
      <Notice>{error}</Notice>
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
      {visible.length ? (
        <div className="wish-grid">
          {visible.map((wish) => (
            <article
              className="wish-card panel"
              key={wish.card.id}
              onFocus={() => {
                focusedCard.current = wish.card.id;
              }}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) focusedCard.current = undefined;
              }}
            >
              <CardImage card={wish.card} />
              <div className="wish-content">
                <h2>{wish.card.title}</h2>
                <CardMeta card={wish.card} />
                <div className="wish-actions">
                  <button
                    className="button secondary"
                    onClick={() => void toggle(wish)}
                    aria-pressed={wish.watched}
                    aria-disabled={toggleUnavailable}
                  >
                    <Check size={16} />{' '}
                    {wish.watched ? 'Готово' : wish.card.kind === 'cinema' ? 'Посмотрено' : 'Сходили'}
                  </button>
                  {wish.card.url && (
                    <a
                      className="icon-button"
                      href={wish.card.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label="Открыть карточку в источнике"
                    >
                      <ExternalLink size={17} />
                    </a>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <Empty
          icon={<Bookmark size={27} />}
          title={items.length ? 'Здесь пока пусто' : 'Вишлист пока пуст'}
        >
          Лайкните вариант во время голосования, чтобы сохранить его здесь.
        </Empty>
      )}
    </>
  );
}

function TasteChart({ mode, entries }: { mode: Mode; entries: Tastes[Mode] }) {
  const maximum = entries.reduce((largest, { count }) => Math.max(largest, count), 1);
  return (
    <section className={'taste-card panel ' + mode}>
      <h3>
        <span className={'mini-mode ' + mode}>
          <ModeIcon mode={mode} size={19} />
        </span>
        {mode === 'cinema' ? 'Любимые жанры' : 'Любимые кухни'}
      </h3>
      {entries.length ? (
        <ul>
          {entries.map(({ name, count }) => (
            <li key={name}>
              <div>
                <span>{name}</span>
                <strong>{count}</strong>
              </div>
              <div className="taste-track" aria-hidden="true">
                <span style={{ width: `${(count / maximum) * 100}%` }} />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="subtle">Лайки в этом формате появятся здесь.</p>
      )}
    </section>
  );
}

export function ProfilePage({
  user,
  tastes,
  method,
  signOut,
}: {
  user: Profile;
  tastes?: Tastes;
  method: AuthMethod;
  signOut: () => void;
}) {
  const modes: Mode[] = ['cinema', 'places'];
  return (
    <>
      <header className="page-heading">
        <h1 tabIndex={-1}>Профиль</h1>
        {tastes && <p>Ваши предпочтения помогают подобрать варианты для следующих игр.</p>}
      </header>
      <div className="profile-card panel">
        <Avatar user={user} size="large" />
        <div>
          <h2>{user.name}</h2>
          <p>
            {method === 'local'
              ? 'Пользователь разработки'
              : method === 'vk'
                ? 'Профиль ВКонтакте'
                : '@' + user.username}
          </p>
        </div>
        {method !== 'vk' && (
          <button type="button" className="button secondary" onClick={signOut}>
            {method === 'local' ? 'Войти по почте' : 'Выйти'}
          </button>
        )}
      </div>
      {tastes && (
        <>
          <h2 className="page-section-title">
            <ChartNoAxesColumn size={22} /> Статистика вкусов
          </h2>
          <div className="taste-grid">
            {modes.map((mode) => (
              <TasteChart key={mode} mode={mode} entries={tastes[mode]} />
            ))}
          </div>
        </>
      )}
    </>
  );
}
