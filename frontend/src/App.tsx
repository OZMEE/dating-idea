import { Bookmark, ChevronLeft, Clock3, House, LoaderCircle, ScanLine, UserRound } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { AccountForm } from './AccountForm';
import { latestServerClock } from './api';
import { roomCreationNeedsVerification } from './createRoom';
import { Home } from './Home';
import { History, ProfilePage, Wishlist } from './Library';
import { profileApi } from './profileApi';
import { JoinDialog, RoomSettingsDialog } from './RoomForms';
import GameRoom from './RoomPage';
import { gameRoomsEnabled } from './rooms';
import { ScreenErrorBoundary } from './ScreenErrorBoundary';
import { createStandardRoomChanges } from './standardRoomChanges';
import { createStandardResultsReader } from './standardResultsReader';
import StandardRoom from './StandardRoomPage';
import { Empty, Notice } from './ui';
import type { Tab } from './types';
import { useHistoryWinners } from './useHistoryWinners';
import { VoteStoreProvider } from './usePendingVote';
import { useProfileResource } from './useProfileResource';
import { useRoomList } from './useRoomList';
import { useRoomInvite, useRoomNavigation } from './useRoomNavigation';
import { useSession, type Session } from './useSession';
import { useWishlist } from './useWishlist';
import { vkAppUrl } from './vk';

const navigation = [
  { tab: 'home', title: 'Главная', icon: House },
  { tab: 'history', title: 'История', icon: Clock3 },
  { tab: 'wishlist', title: 'Вишлист', icon: Bookmark },
  { tab: 'profile', title: 'Профиль', icon: UserRound },
] as const;

function Loading({ text = 'Загружаем…' }: { text?: string }) {
  return (
    <div className="loading" role="status">
      <LoaderCircle size={23} /> {text}
    </div>
  );
}

function SessionScreen({
  invite,
  session,
  retry,
  retryBlocked,
}: {
  invite: string;
  session: Session;
  retry: () => void;
  retryBlocked: boolean;
}) {
  if (session.status === 'expired') {
    const link = vkAppUrl(invite);
    return (
      <Empty icon={<UserRound size={27} />} title="Сессия истекла">
        <p role="alert">Войдите снова, чтобы продолжить.</p>
        <div className="dialog-actions">
          <button className="button secondary" onClick={retry} disabled={retryBlocked}>
            Повторить вход
          </button>
          {link && (
            <a className="button primary" href={link}>
              Открыть во ВКонтакте
            </a>
          )}
        </div>
      </Empty>
    );
  }
  if (session.status === 'error') {
    return (
      <Empty icon={<UserRound size={27} />} title="Не удалось войти">
        <p role="alert">{session.message}</p>
        <button className="button secondary" onClick={retry} disabled={retryBlocked}>
          Повторить вход
        </button>
      </Empty>
    );
  }
  return <Loading text="Загружаем приложение…" />;
}

function AppShell({
  header,
  children,
  goHome,
  openedRoomId,
  joiningRoom = false,
}: {
  header?: ReactNode;
  children: ReactNode;
  goHome?: () => void;
  openedRoomId?: string;
  joiningRoom?: boolean;
}) {
  const content = useRef<HTMLElement>(null);
  const previousRoomId = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (joiningRoom) return;
    const leavingRoom = Boolean(previousRoomId.current) && !openedRoomId;
    previousRoomId.current = openedRoomId;
    const activeElement = document.activeElement;
    // Уход из комнаты может удалить кнопку с фокусом. Сохраняем фокус на постоянных элементах навигации.
    const focusLost = activeElement === document.body || !activeElement?.isConnected;
    if (!openedRoomId && !(leavingRoom && focusLost)) return;
    const heading = content.current?.querySelector<HTMLElement>('h1[tabindex="-1"]');
    (heading ?? content.current)?.focus({ preventScroll: true });
  }, [joiningRoom, openedRoomId]);

  function skipToContent(event: MouseEvent<HTMLAnchorElement>) {
    // Переход к содержимому не должен заменять код комнаты в адресной строке.
    event.preventDefault();
    content.current?.focus();
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#content" onClick={skipToContent}>
        Перейти к содержимому
      </a>
      <header className="topbar">
        <div className="topbar-inner">
          {goHome ? (
            <button className="brand" onClick={goHome} aria-label="Вместе — главная">
              <img src="/mark.svg" alt="" width="40" height="40" /> <span>вместе</span>
            </button>
          ) : (
            <span className="brand">
              <img src="/mark.svg" alt="" width="40" height="40" /> <span>вместе</span>
            </span>
          )}
          {header}
        </div>
      </header>
      <main ref={content} className="content" id="content" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}

export function App() {
  const { session, retry, retryBlocked, localAvailable, signOut, enterAccount } = useSession();
  const invite = useRoomInvite();
  if (session.status === 'ready') {
    return (
      <VoteStoreProvider key={session.user.id}>
        <Workspace user={session.user} method={session.method} signOut={signOut} />
      </VoteStoreProvider>
    );
  }
  return (
    <AppShell>
      {session.status === 'account' ? (
        <AccountForm
          invite={invite}
          expired={session.expired}
          onSuccess={enterAccount}
          onLocalLogin={localAvailable && !retryBlocked ? retry : undefined}
        />
      ) : (
        <SessionScreen invite={invite} session={session} retry={retry} retryBlocked={retryBlocked} />
      )}
    </AppShell>
  );
}

type WorkspaceProps = Pick<Extract<Session, { status: 'ready' }>, 'user' | 'method'> & {
  signOut: () => void;
};

function Workspace({ user, method, signOut }: WorkspaceProps) {
  const [tab, setTab] = useState<Tab>('home');
  const [standardChanges] = useState(createStandardRoomChanges);
  useSyncExternalStore(standardChanges.subscribe, standardChanges.getVersion);
  const [resultsReader] = useState(createStandardResultsReader);
  const {
    opened,
    joiningInvite: joining,
    dialog,
    pending,
    error,
    joinError,
    joinBlocked,
    leave,
    showDialog,
    closeDialog,
    openRoom,
    create,
    join,
    joinFromHome,
  } = useRoomNavigation();
  const busy = pending === 'manual';
  const roomListVisible = !opened && !joining && (tab === 'home' || tab === 'history');
  const rooms = useRoomList(
    roomListVisible,
    gameRoomsEnabled ? undefined : standardChanges.reconcileListTitle,
  );
  const history = useHistoryWinners(
    rooms.data,
    !opened && !joining && tab === 'history',
    rooms.clock,
    resultsReader,
  );
  const roomRows = rooms.data?.map((room) => ({
    ...room,
    title: standardChanges.displayTitle(room.id, room.title, 'list'),
  }));
  const wish = useWishlist(gameRoomsEnabled && !opened && tab === 'wishlist');
  const tastes = useProfileResource(profileApi.tastes, gameRoomsEnabled && !opened && tab === 'profile');

  function navigate(next: Tab) {
    if (roomListVisible && (next === 'history' || (tab === 'history' && next === 'home')))
      rooms.revalidate();
    leave();
    setTab(next);
    window.scrollTo(0, 0);
  }

  const activeSection = navigation.find((item) => item.tab === tab);
  return (
    <AppShell
      goHome={() => navigate('home')}
      openedRoomId={opened?.room.id}
      joiningRoom={joining}
      header={
        <>
          <nav className="navigation" aria-label="Разделы приложения">
            {navigation.map(({ tab: target, title, icon: Icon }) => {
              const active = tab === target && !opened;
              return (
                <button
                  type="button"
                  className={'nav-link' + (active ? ' active' : '')}
                  key={target}
                  onClick={() => navigate(target)}
                  aria-current={active ? 'page' : undefined}
                >
                  <Icon size={19} />
                  <span>{title}</span>
                </button>
              );
            })}
          </nav>
          {opened ? (
            <button className="button back-button" onClick={() => navigate(tab)}>
              <ChevronLeft size={18} /> {activeSection?.title}
            </button>
          ) : (
            tab !== 'home' && (
              <button
                className="button join-button"
                aria-haspopup="dialog"
                disabled={busy || joining}
                onClick={() => showDialog({ kind: 'join' })}
              >
                <ScanLine size={18} />
                <span>Войти по коду</span>
              </button>
            )
          )}
        </>
      }
    >
      {joining && <Loading text="Подключаемся к комнате…" />}
      {!joining && opened && (
        <>
          {!dialog && <Notice>{error}</Notice>}
          <ScreenErrorBoundary
            key={opened.room.id}
            title="Не удалось открыть комнату"
            onExit={() => navigate('home')}
          >
            {/* Экран выбранного режима входит в сборку. Открытие комнаты требует только запроса данных. */}
            {opened.kind === 'game'
              ? gameRoomsEnabled && (
                  <GameRoom
                    initial={{
                      room: rooms.restoreGameResult(opened.room),
                      clock: latestServerClock(rooms.clock, opened.clock),
                    }}
                    user={user}
                    goHome={() => navigate('home')}
                    onFinished={rooms.rememberFinishedGame}
                    onUnavailable={rooms.rememberUnavailable}
                  />
                )
              : !gameRoomsEnabled && (
                  <StandardRoom
                    initial={{ data: opened.room, clock: latestServerClock(rooms.clock, opened.clock) }}
                    changes={standardChanges}
                    resultsReader={resultsReader}
                    user={user}
                    goHome={() => navigate('home')}
                    onFinished={rooms.rememberFinished}
                    onWinner={history.rememberWinner}
                    onUnavailable={rooms.rememberUnavailable}
                  />
                )}
          </ScreenErrorBoundary>
        </>
      )}
      {!joining && !opened && (
        <div className="screen" key={tab}>
          {!dialog && <Notice>{error}</Notice>}
          {tab === 'home' && (
            <Home
              rooms={roomRows ?? []}
              loadingRooms={!rooms.data && !rooms.error}
              roomsError={rooms.error?.message ?? ''}
              reloadRooms={rooms.reload}
              choose={(mode) => showDialog({ kind: 'create', mode })}
              openRoom={(id) => void openRoom(id, rooms.rememberUnavailable)}
              onJoin={(code) => void joinFromHome(code)}
              busy={busy}
              joinError={joinError}
              joinBlocked={joinBlocked}
            />
          )}
          {tab === 'history' && (
            <>
              <ResourceError error={rooms.error} retry={rooms.reload} />
              {roomRows ? (
                <History
                  rooms={roomRows}
                  results={history.results}
                  busy={busy}
                  openRoom={(id) => void openRoom(id, rooms.rememberUnavailable)}
                  retryResults={history.retry}
                />
              ) : (
                !rooms.error && <Loading />
              )}
            </>
          )}
          {tab === 'wishlist' && (
            <>
              <ResourceError error={wish.error} retry={wish.reload} />
              {gameRoomsEnabled ? (
                wish.data ? (
                  <Wishlist
                    items={wish.data}
                    saving={wish.saving}
                    refreshing={wish.refreshing}
                    error={wish.saveError}
                    onToggle={wish.toggle}
                  />
                ) : (
                  !wish.error && <Loading />
                )
              ) : (
                <Empty icon={<Bookmark size={27} />} title="Вишлист пока недоступен">
                  Он появится после подключения игрового API.
                </Empty>
              )}
            </>
          )}
          {tab === 'profile' && (
            <>
              <ProfilePage user={user} tastes={tastes.data} method={method} signOut={signOut} />
              <ResourceError error={tastes.error} retry={tastes.reload} />
              {gameRoomsEnabled && !tastes.data && !tastes.error && <Loading />}
            </>
          )}
        </div>
      )}
      {dialog?.kind === 'join' && (
        <JoinDialog
          key={dialog.code}
          initial={dialog.code}
          onClose={closeDialog}
          onJoin={join}
          busy={busy}
          blocked={joinBlocked}
          error={error}
        />
      )}
      {dialog?.kind === 'create' &&
        (gameRoomsEnabled ? (
          <RoomSettingsDialog
            key={dialog.mode}
            kind="game"
            mode={dialog.mode}
            onClose={closeDialog}
            needsVerification={(title, filters) =>
              roomCreationNeedsVerification({ kind: 'game', mode: dialog.mode, title, filters })
            }
            onSave={(title, filters, startNew) =>
              void create({ kind: 'game', mode: dialog.mode, title, filters }, rooms.reload, startNew)
            }
            busy={busy}
            error={error}
          />
        ) : (
          <RoomSettingsDialog
            key={dialog.mode}
            kind="standard"
            mode={dialog.mode}
            onClose={closeDialog}
            needsVerification={(title) => roomCreationNeedsVerification({ kind: 'standard', title })}
            onSave={(title, startNew) =>
              void create({ kind: 'standard', title }, rooms.reload, startNew)
            }
            busy={busy}
            error={error}
          />
        ))}
    </AppShell>
  );
}

function ResourceError({ error, retry }: { error?: Error; retry: () => void }) {
  if (!error) return null;
  return (
    <div className="resource-error">
      <Notice>{error.message}</Notice>
      <button className="button secondary" onClick={retry}>
        Повторить
      </button>
    </div>
  );
}
