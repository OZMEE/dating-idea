import {
  Check,
  CircleHelp,
  LogOut,
  MapPin,
  RefreshCw,
  Settings2,
  Sparkles,
  Trophy,
  UserMinus,
  UsersRound,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { authMode } from './auth';
import { BattleRound } from './BattleRound';
import { OptionDialog, RoomSettingsDialog } from './RoomForms';
import { RoomInvitation, RoomOptions, UnavailableRoom, VoteRecovery, WinnerCard } from './RoomParts';
import { SwipeDeck } from './SwipeDeck';
import { cuisines, genres } from './roomFilters';
import type { GameRoomSnapshot } from './gameRooms';
import type { Profile, Room } from './types';
import { Avatar, CloseButton, dateLabel, Dialog, ModeIcon, modeLabel, Notice, statusLabel } from './ui';
import { useGameRoom } from './useGameRoom';
import { useGameRoomActions } from './useGameRoomActions';
import { useResultAnnouncement } from './useResultAnnouncement';

const memberLabel = {
  ready: 'Готов',
  waiting: 'В лобби',
  voting: 'Свайпает',
  choosing: 'В финале',
  finished: 'Закончил',
};
const outcomes = {
  match: ['Это мэтч!', 'Все участники выбрали этот вариант.'],
  score: ['Есть победитель!', 'Этот вариант набрал больше всего баллов.'],
  battle: ['Есть победитель!', 'Итог финального раунда.'],
  empty: ['Вариант не выбран', 'Никто не поставил лайк оставшимся карточкам.'],
};

function Participants({
  room,
  user,
  busy,
  onRemove,
}: {
  room: Room;
  user: Profile;
  busy: boolean;
  onRemove: (id: string) => void;
}) {
  const lobby = room.status === 'lobby';
  const isOwner = room.owner_id === user.id;
  const alone =
    room.participant_count === 1 &&
    room.participants.length === 1 &&
    room.participants[0].id === user.id;
  return (
    <aside className="panel participants">
      <h2>
        <UsersRound size={21} /> Участники <span>{room.participant_count}</span>
      </h2>
      <ul>
        {room.participants.map((participant) => (
          <li key={participant.id}>
            <Avatar user={participant} />
            <div className="participant-name">
              <strong>{participant.id === user.id ? 'Вы' : participant.name}</strong>
              <span>
                {participant.id === room.owner_id
                  ? 'Организатор'
                  : participant.id === user.id
                    ? user.name
                    : ''}
              </span>
            </div>
            <span className={'member-status ' + participant.status}>
              {memberLabel[participant.status]}
            </span>
            {lobby && isOwner && participant.id !== user.id && (
              <button
                className="icon-button"
                disabled={busy}
                onClick={() => onRemove(participant.id)}
                aria-label={'Удалить из лобби — ' + participant.name}
                title="Удалить из лобби"
              >
                <UserMinus size={17} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {lobby && alone && (
        <p className="subtle">Поделитесь приглашением, чтобы друзья появились в лобби.</p>
      )}
      {lobby && !isOwner && (
        <button className="text-button" disabled={busy} onClick={() => onRemove(user.id)}>
          <LogOut size={17} /> Покинуть комнату
        </button>
      )}
    </aside>
  );
}

function describeFilters(room: Room) {
  const { filters, mode } = room;
  if (mode === 'places') {
    const cuisine = cuisines.find(([key]) => key === filters.cuisine)?.[1] ?? filters.cuisine;
    return [cuisine, (filters.radius / 1000).toLocaleString('ru-RU') + ' км']
      .filter(Boolean)
      .join(' · ');
  }
  const genre = genres.find(([key]) => key === filters.genre)?.[1] ?? filters.genre;
  const from = filters.year_from > 1900 ? 'с ' + filters.year_from + ' г.' : '';
  const to = filters.year_to < new Date().getFullYear() ? 'до ' + filters.year_to + ' г.' : '';
  return [genre, from, to].filter(Boolean).join(' · ');
}

export default function RoomPage({
  initial,
  user,
  goHome,
  onFinished,
  onUnavailable,
}: {
  initial: GameRoomSnapshot;
  user: Profile;
  goHome: () => void;
  onFinished?: (room: Room) => void;
  onUnavailable?: (id: string) => void;
}) {
  const gameRoom = useGameRoom(initial);
  // Запись результата в истории обновляет входные данные. Для объявления важен снимок при открытии экрана.
  const [openedFinished] = useState(() => gameRoom.room.status === 'finished');
  const { room, clock, battleWindow, battleRecovery, connection } = gameRoom;
  const unavailable = connection === 'unavailable';
  const actions = useGameRoomActions(gameRoom, user.id, goHome);
  const { pending, error, clearError } = actions;
  const retrying = actions.pendingVote?.status === 'retrying';
  const recoveryVote =
    retrying || actions.pendingVote?.status === 'unconfirmed'
      ? actions.pendingVote?.selection
      : undefined;
  const heading = useRef<HTMLHeadingElement>(null);
  const winnerTitleId = useId();
  const checkingStart = room.status === 'lobby' && actions.startNeedsCheck;
  const refreshMessage = actions.refreshError
    ? 'Не удалось обновить комнату. ' + actions.refreshError
    : battleRecovery === 'unresolved'
      ? 'Итоги раунда пока недоступны.'
      : '';
  const showManualRefresh =
    Boolean(refreshMessage || battleRecovery) ||
    actions.accessNeedsCheck ||
    checkingStart ||
    (room.status === 'battle' && !clock);
  const [dialog, setDialog] = useState<'option' | 'settings' | 'rules'>();
  const isOwner = room.owner_id === user.id;
  // Пока проверяем доступ, форма остаётся смонтированной и сохраняет черновик.
  const dialogAllowed =
    dialog === 'rules'
      ? room.status === 'voting'
      : room.status === 'lobby' && (dialog !== 'settings' || isOwner);
  const activeDialog = dialogAllowed ? dialog : undefined;
  const [matchDismissed, setMatchDismissed] = useState(false);
  const processing = Boolean(pending) || actions.refreshing;
  const busy = processing || actions.accessNeedsCheck;
  const ready = actions.canStart;
  const myStatus = room.participants.find((member) => member.id === user.id)?.status;
  const meReady = myStatus === 'ready';
  const readinessKnown = meReady || myStatus === 'waiting';
  const showMatch = !openedFinished && room.reason === 'match' && !matchDismissed;
  const outcome = room.reason
    ? outcomes[room.reason]
    : room.winner
      ? ['Есть победитель!', '']
      : outcomes.empty;
  const resultTitle = outcome[0];
  const winnerTitle = room.winner?.title;
  const { heading: resultHeading, announcement: resultAnnouncement } = useResultAnnouncement(
    room.status === 'finished' && !(showMatch && winnerTitle),
    resultTitle,
    winnerTitle,
    !openedFinished,
  );
  const refreshNotice = showManualRefresh && (
    <div className="resource-error">
      <Notice>{refreshMessage}</Notice>
      {(actions.accessNeedsCheck || checkingStart) && actions.refreshing && (
        <p className="connection" role="status">
          {actions.accessNeedsCheck
            ? 'Проверяем доступ к комнате…'
            : 'Проверяем, началось ли голосование…'}
        </p>
      )}
      <button
        className="button secondary"
        disabled={processing}
        onClick={() => void actions.reloadRoom()}
      >
        {refreshMessage ? 'Повторить обновление' : 'Обновить комнату'}
      </button>
    </div>
  );

  useEffect(() => {
    if (room.status === 'finished') onFinished?.(room);
  }, [onFinished, room]);

  useEffect(() => {
    if (unavailable) onUnavailable?.(room.id);
  }, [onUnavailable, room.id, unavailable]);

  useEffect(() => {
    // Закрытая при смене этапа или организатора форма не должна открыться снова сама.
    if (!dialog || dialogAllowed) return;
    setDialog((current) => (current === dialog ? undefined : current));
    const focused = document.activeElement;
    if (focused === document.body || !focused?.isConnected)
      heading.current?.focus({ preventScroll: true });
  }, [dialog, dialogAllowed]);

  function showDialog(next: 'option' | 'settings' | 'rules') {
    clearError();
    setDialog(next);
  }

  function closeDialog() {
    if (pending) return;
    clearError();
    setDialog(undefined);
  }

  if (unavailable) return <UnavailableRoom goHome={goHome} />;

  return (
    <>
      <header className="room-heading">
        <div className="room-heading-copy">
          <div className="room-kicker">
            <span className={'mini-mode ' + room.mode}>
              <ModeIcon mode={room.mode} size={19} />
            </span>
            <span>{modeLabel[room.mode]}</span>
          </div>
          <h1 ref={heading} tabIndex={-1}>
            {room.title}
          </h1>
          <div className="room-subtitle">
            <span className={'badge ' + (room.status !== 'finished' ? 'badge-live' : '')}>
              {statusLabel[room.status]}
            </span>
            <span>
              {room.status === 'finished'
                ? dateLabel(room.finished_at || room.created_at)
                : describeFilters(room)}
            </span>
          </div>
        </div>
        {room.status !== 'finished' && (
          <div className="lobby-actions">
            {room.status === 'lobby' && isOwner && (
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => showDialog('settings')}
              >
                <Settings2 size={18} /> Настройки
              </button>
            )}
            {room.status === 'voting' && (
              <button className="button secondary rules-button" onClick={() => showDialog('rules')}>
                <CircleHelp size={18} /> Правила
              </button>
            )}
            {!showManualRefresh && (
              <button
                className="button secondary"
                disabled={processing}
                onClick={() => void actions.reloadRoom()}
              >
                <RefreshCw size={18} /> Обновить комнату
              </button>
            )}
          </div>
        )}
      </header>
      <Notice>{!activeDialog && error}</Notice>
      {!activeDialog && refreshNotice}
      {connection === 'connecting' && (
        <p className="connection" role="status">
          Подключаем обновления комнаты…
        </p>
      )}
      <div className="room-grid">
        <div className="room-main">
          {room.status === 'lobby' && !actions.accessNeedsCheck && (
            <>
              <RoomInvitation code={room.invite_code} mode={room.mode}>
                <div className="start-area">
                  {isOwner ? (
                    <>
                      {myStatus === 'waiting' && (
                        <button
                          className="button secondary wide"
                          disabled={busy}
                          onClick={() => void actions.readyUp(true)}
                        >
                          <Check size={20} /> Я готов
                        </button>
                      )}
                      <button
                        className="button primary wide"
                        disabled={!ready || busy || checkingStart}
                        onClick={() => void actions.start()}
                      >
                        {room.mode === 'places' ? <MapPin size={20} /> : <Sparkles size={20} />}
                        {pending === 'start'
                          ? 'Подбираем варианты…'
                          : room.mode === 'places'
                            ? 'Найти места рядом'
                            : 'Начать голосование'}
                      </button>
                      {!ready && <p className="subtle">Подождите, пока все участники будут готовы.</p>}
                      {room.mode === 'places' && authMode === 'local' && (
                        <button
                          className="text-button"
                          disabled={!ready || busy || checkingStart}
                          onClick={() => void actions.start(true)}
                        >
                          Использовать демо-колоду
                        </button>
                      )}
                    </>
                  ) : (
                    <button
                      className={'button wide ' + (meReady ? 'secondary' : 'primary')}
                      disabled={busy || !readinessKnown}
                      onClick={() => void actions.readyUp(!meReady)}
                    >
                      <Check size={20} />
                      {!readinessKnown
                        ? 'Уточняем готовность…'
                        : meReady
                          ? 'Готовность подтверждена'
                          : 'Я готов'}
                    </button>
                  )}
                </div>
              </RoomInvitation>
              <RoomOptions
                options={room.custom_options}
                busy={busy}
                onAdd={() => showDialog('option')}
                canRemove={(card) => isOwner || user.id === card.participant_owner_id}
                onRemove={(id) => void actions.removeOption(id)}
              />
            </>
          )}
          {room.status === 'voting' && (
            <SwipeDeck
              deck={actions.deck}
              done={actions.voted}
              total={room.total}
              busy={busy || Boolean(actions.pendingVote)}
              weightedVoting
              superlikeUsed={actions.superlikeUsed}
              onVote={(card, value) => actions.vote(card.id, value)}
            />
          )}
          {actions.battle && battleWindow && (
            <BattleRound
              battle={actions.battle}
              window={battleWindow}
              busy={busy || Boolean(actions.pendingVote)}
              onChoice={(round, card) => void actions.choose(round, card.id)}
            />
          )}
          {room.status === 'finished' && (
            <section className="panel result-panel">
              <span className="section-icon cinema">
                {room.reason === 'match' ? <Sparkles size={25} /> : <Trophy size={25} />}
              </span>
              <h2
                ref={resultHeading}
                tabIndex={-1}
                aria-describedby={room.winner ? winnerTitleId : undefined}
              >
                {resultTitle}
              </h2>
              {outcome[1] && <p className="subtle">{outcome[1]}</p>}
              {room.winner && <WinnerCard card={room.winner} titleId={winnerTitleId} />}
              <button className="button primary" onClick={goHome}>
                На главную
              </button>
            </section>
          )}
          {recoveryVote && (
            <VoteRecovery
              checking={actions.refreshing || retrying}
              disabled={busy}
              focusOnExit={heading}
              onRetry={() => void actions.retryVote(recoveryVote)}
            />
          )}
        </div>
        <Participants
          room={room}
          user={user}
          busy={busy}
          onRemove={(id) => void actions.removeParticipant(id)}
        />
      </div>
      {activeDialog === 'settings' && (
        <RoomSettingsDialog
          kind="game"
          mode={room.mode}
          existing={room}
          busy={busy}
          error={error}
          feedback={refreshNotice}
          onClose={closeDialog}
          onSave={(title, filters) =>
            void actions.changeSettings(title, filters, () =>
              setDialog((current) => (current === 'settings' ? undefined : current)),
            )
          }
        />
      )}
      {activeDialog === 'option' && (
        <OptionDialog
          busy={busy}
          error={error}
          feedback={refreshNotice}
          onClose={closeDialog}
          onAdd={(option, startNew) =>
            void actions.addOption(
              option,
              () => setDialog((current) => (current === 'option' ? undefined : current)),
              startNew,
            )
          }
          needsVerification={actions.optionNeedsVerification}
        />
      )}
      {activeDialog === 'rules' && (
        <Dialog title="Правила голосования" onClose={closeDialog}>
          <CloseButton onClose={closeDialog} />
          <h2>Как голосовать</h2>
          <ul className="rule-list">
            <li>Лайк даёт +1 балл. Свайпните карточку вправо или нажмите на сердце.</li>
            <li>Суперлайк даёт +3 балла. Использовать его можно один раз за игру.</li>
            <li>Свайп влево пропускает карточку. Вето убирает её у всех участников.</li>
            <li>Если лидеров несколько, вы выберете победителя в коротких раундах с таймером.</li>
          </ul>
          {refreshNotice}
        </Dialog>
      )}
      {showMatch && room.winner && (
        <Dialog title="Это мэтч!" onClose={() => setMatchDismissed(true)} variant="match-dialog">
          <div className="match-spark" aria-hidden="true">
            <Sparkles size={34} />
          </div>
          <h2>Это мэтч!</h2>
          <p className="subtle">Вся компания выбрала один вариант.</p>
          <WinnerCard card={room.winner} />
          <button className="button primary wide" onClick={() => setMatchDismissed(true)}>
            Посмотреть итог
          </button>
        </Dialog>
      )}
      <p className="visually-hidden" role="status">
        {resultAnnouncement}
      </p>
    </>
  );
}
