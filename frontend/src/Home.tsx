import { ChevronRight, DoorOpen, Plus, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { ModeIcon, modeLabel, statusLabel } from './ui';
import { JoinForm } from './RoomForms';
import type { Mode, RoomSummary } from './types';

const formats: Record<Mode, string> = {
  cinema: 'Что посмотрим вместе?',
  places: 'Где встретимся?',
};
const modes: Mode[] = ['cinema', 'places'];

export function Home({
  rooms,
  loadingRooms,
  roomsError,
  reloadRooms,
  choose,
  openRoom,
  onJoin,
  busy,
  joinError,
  joinBlocked,
}: {
  rooms: RoomSummary[];
  loadingRooms: boolean;
  roomsError: string;
  reloadRooms: () => void;
  choose: (mode: Mode) => void;
  openRoom: (id: string) => void;
  onJoin: (code: string) => void;
  busy: boolean;
  joinError: string;
  joinBlocked: boolean;
}) {
  const active = rooms.filter((room) => room.status !== 'finished');
  const [showAll, setShowAll] = useState(false);
  return (
    <div className="home-layout">
      <section className="home-plans" aria-labelledby="home-title">
        <header className="home-heading">
          <h1 id="home-title" tabIndex={-1}>
            Спланируем вечер?
          </h1>
          <p>Создайте комнату, позовите друзей и выберите план голосованием.</p>
        </header>
        <div className="mode-grid">
          {modes.map((mode) => (
            <button
              type="button"
              className={'mode-tile ' + mode}
              aria-label={modeLabel[mode] + ' — создать комнату'}
              key={mode}
              onClick={() => choose(mode)}
              disabled={busy}
            >
              <span className="mode-copy">
                <strong>{modeLabel[mode]}</strong>
                <span>{formats[mode]}</span>
              </span>
              <img
                src={'/images/plans-' + mode + '.webp'}
                width={544}
                height={544}
                alt=""
                draggable={false}
              />
              <span className="mode-action">
                <Plus size={18} /> Создать комнату
              </span>
            </button>
          ))}
        </div>
      </section>
      <aside className="home-rail">
        <section className="panel join-panel" aria-labelledby="join-title">
          <div className="rail-heading">
            <span className="mini-mode">
              <DoorOpen size={20} />
            </span>
            <h2 id="join-title">Войти в комнату</h2>
          </div>
          <JoinForm onJoin={onJoin} busy={busy} blocked={joinBlocked} error={joinError} inline />
        </section>
        <section className="panel rooms-panel" aria-labelledby="active-title">
          <div className="rail-heading">
            <span className="mini-mode">
              <UsersRound size={20} />
            </span>
            <h2 id="active-title">Ваши комнаты</h2>
          </div>
          {active.length ? (
            <div className="active-list">
              {(showAll ? active : active.slice(0, 3)).map((room) => (
                <button
                  type="button"
                  className="active-room"
                  key={room.id}
                  onClick={() => openRoom(room.id)}
                  disabled={busy}
                >
                  <span className={'mini-mode ' + (room.mode ?? '')}>
                    <ModeIcon mode={room.mode} size={17} />
                  </span>
                  <span className="active-title">
                    <strong>{room.title}</strong>
                    <small>{room.mode ? statusLabel[room.status] : 'Открыта'}</small>
                  </span>
                  <ChevronRight className="room-chevron" size={17} />
                </button>
              ))}
            </div>
          ) : (
            !roomsError && (
              <p className="subtle">
                {loadingRooms ? 'Загружаем комнаты…' : 'Активных комнат пока нет.'}
              </p>
            )
          )}
          {roomsError && (
            <>
              <p className="subtle" role="status">
                {roomsError}
              </p>
              <button className="text-button" onClick={reloadRooms}>
                Повторить
              </button>
            </>
          )}
          {active.length > 3 && (
            <button
              className="text-button"
              aria-expanded={showAll}
              onClick={() => setShowAll((current) => !current)}
            >
              {showAll ? 'Свернуть' : 'Все активные комнаты'}
            </button>
          )}
        </section>
      </aside>
    </div>
  );
}
