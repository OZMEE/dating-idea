import { History, RefreshCw, Settings2, Trophy, UsersRound } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { OptionDialog, RoomSettingsDialog } from './RoomForms';
import {
  RoomInvitation,
  RoomMembers,
  RoomOptions,
  UnavailableRoom,
  VoteRecovery,
  WinnerCard,
} from './RoomParts';
import { SwipeDeck } from './SwipeDeck';
import { SwipeHistoryDialog } from './SwipeHistoryDialog';
import type { StandardRoomChanges } from './standardRoomChanges';
import type { StandardResultsReader } from './standardResultsReader';
import type { StandardRoomSnapshot } from './standardRooms';
import type { Card, Profile } from './types';
import { dateLabel, Notice } from './ui';
import { useResultAnnouncement } from './useResultAnnouncement';
import { useStandardRoom } from './useStandardRoom';

export default function StandardRoomPage({
  initial,
  changes,
  resultsReader,
  user,
  goHome,
  onFinished,
  onWinner,
  onUnavailable,
}: {
  initial: StandardRoomSnapshot;
  changes?: StandardRoomChanges;
  resultsReader?: StandardResultsReader;
  user: Profile;
  goHome: () => void;
  onFinished?: (id: string, finishedAt: string | null) => void;
  onWinner?: (id: string, winner: Card | null) => void;
  onUnavailable?: (id: string) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const winnerTitleId = useId();
  const [dialog, setDialog] = useState<'option' | 'settings' | 'swipes'>();
  const {
    room,
    board,
    finished,
    open,
    unavailable,
    awaitingDeadline,
    refreshing,
    checkingRoom,
    actionsBusy,
    busy,
    closing,
    checkingClosure,
    error,
    readError,
    winner,
    pendingVote,
    recoveryVote,
    voteConflict,
    retrying,
    clearError,
    refresh,
    readSwipeHistory,
    addOption,
    optionNeedsVerification,
    updateTitle,
    closeRoom,
    submitVote,
    vote,
  } = useStandardRoom({
    initial,
    changes,
    resultsReader,
    dismissDialog: () => setDialog(undefined),
    onFinished,
    onWinner,
    onUnavailable,
  });
  const resultTitle = winner ? 'Есть победитель!' : 'Вариант не выбран';
  const result = useResultAnnouncement(finished && winner !== undefined, resultTitle, winner?.title);

  const canManage = room.owner_id === user.id;

  function showDialog(next: 'option' | 'settings') {
    clearError();
    setDialog(next);
  }

  function closeDialog() {
    if (busy) return;
    clearError();
    setDialog(undefined);
  }

  if (unavailable) {
    return <UnavailableRoom goHome={goHome} message={unavailable.message} />;
  }

  return (
    <>
      <header className="room-heading standard-room-heading">
        <div className="room-heading-copy">
          <div className="room-kicker">
            <span className="mini-mode">
              <UsersRound size={19} />
            </span>
            Комната
          </div>
          <h1 ref={heading} tabIndex={-1}>
            {room.title}
          </h1>
          <div className="room-subtitle">
            <span className={'badge' + (open ? ' badge-live' : '')}>
              {open ? 'Открыта' : 'Завершена'}
            </span>
            <span>{dateLabel(room.created_at)}</span>
          </div>
        </div>
        <div className="lobby-actions">
          <button
            className="button secondary room-tool"
            disabled={busy || refreshing}
            onClick={refresh}
            title="Обновить"
          >
            <RefreshCw size={18} /> <span>{refreshing ? 'Обновляем…' : 'Обновить'}</span>
          </button>
          <button
            type="button"
            className="button secondary my-swipes"
            aria-haspopup="dialog"
            disabled={actionsBusy || (open && refreshing)}
            onClick={() => setDialog('swipes')}
          >
            <History size={18} /> Мои свайпы
          </button>
          {open && canManage && (
            <button
              className="button secondary room-tool"
              title="Настройки"
              disabled={actionsBusy}
              onClick={() => showDialog('settings')}
            >
              <Settings2 size={18} /> <span>Настройки</span>
            </button>
          )}
        </div>
      </header>
      <Notice>{readError?.message || (open && !dialog && error)}</Notice>
      {closing && open && (
        <p className="connection" role="status">
          Завершаем голосование…
        </p>
      )}
      {awaitingDeadline && !checkingRoom && !readError && (
        <p className="connection" role="status">
          Уточняем срок голосования по серверу…
        </p>
      )}
      {checkingRoom && open && (
        <p className="connection" role="status">
          {refreshing
            ? checkingClosure
              ? 'Проверяем, завершилось ли голосование…'
              : 'Проверяем доступ к комнате…'
            : 'Обновите комнату, чтобы продолжить.'}
        </p>
      )}
      {!checkingRoom && (!board || (!open && winner === undefined)) && !readError && (
        <p className="connection" role="status">
          {open ? 'Загружаем комнату…' : 'Загружаем результаты…'}
        </p>
      )}
      <div className="room-grid">
        <div className="room-main">
          {board?.status === 'open' && open && (
            <>
              <RoomOptions
                options={board.options}
                busy={actionsBusy}
                onAdd={() => showDialog('option')}
              />
              {board.options.length > 0 && (board.deck.length > 0 || !recoveryVote) && (
                <SwipeDeck
                  deck={board.deck}
                  total={board.options.length}
                  done={Math.max(0, board.options.length - board.deck.length)}
                  busy={actionsBusy || Boolean(pendingVote)}
                  onVote={vote}
                />
              )}
            </>
          )}
          {finished && winner !== undefined && (
            <section className="panel result-panel">
              <span className="section-icon cinema">
                <Trophy size={25} />
              </span>
              <h2
                ref={result.heading}
                tabIndex={-1}
                aria-describedby={winner ? winnerTitleId : undefined}
              >
                {resultTitle}
              </h2>
              {winner && <WinnerCard card={winner} titleId={winnerTitleId} />}
              <button className="button primary" onClick={goHome}>
                На главную
              </button>
            </section>
          )}
          {recoveryVote?.kind === 'swipe' &&
            (retrying ||
              (open &&
                board?.status === 'open' &&
                board.options.some(({ id }) => id === recoveryVote.cardId))) && (
              <VoteRecovery
                checking={refreshing || retrying}
                disabled={actionsBusy}
                message={
                  voteConflict
                    ? 'Для этой карточки уже сохранён другой выбор. Повтор отправит ваш голос.'
                    : undefined
                }
                focusOnExit={heading}
                onRetry={() => void submitVote(recoveryVote.cardId, recoveryVote.value, { retry: true })}
              />
            )}
        </div>
        <div className="room-sidebar">
          <RoomMembers user={user} ownerId={room.owner_id} />
          {open && !checkingRoom && (
            <RoomInvitation code={room.invite_code} mode={null}>
              {canManage && (
                <div className="start-area">
                  <button
                    className="button secondary wide"
                    disabled={busy}
                    onClick={() => void closeRoom()}
                  >
                    Завершить голосование
                  </button>
                </div>
              )}
            </RoomInvitation>
          )}
        </div>
      </div>
      {dialog === 'swipes' && (
        <SwipeHistoryDialog
          current={open && board?.status === 'open' && !readError ? board : undefined}
          load={readSwipeHistory}
          onClose={closeDialog}
        />
      )}
      {open && dialog === 'option' && (
        <OptionDialog
          busy={busy}
          error={error}
          onClose={closeDialog}
          onAdd={addOption}
          needsVerification={optionNeedsVerification}
        />
      )}
      {open && dialog === 'settings' && (
        <RoomSettingsDialog
          kind="standard"
          mode={null}
          existing={room}
          busy={busy}
          error={error}
          onClose={closeDialog}
          onSave={updateTitle}
        />
      )}
      <p className="visually-hidden" role="status">
        {result.announcement}
      </p>
    </>
  );
}
