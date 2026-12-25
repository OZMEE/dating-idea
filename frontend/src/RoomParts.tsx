import {
  Check,
  CircleAlert,
  Copy,
  ExternalLink,
  Link2,
  Plus,
  Share2,
  Trash2,
  UsersRound,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Card, Mode, User } from './types';
import { Avatar, CardImage, CardMeta, cardSource, CloseButton, Dialog, Notice } from './ui';
import { copyInvite, inviteUrl, shareInvite } from './vk';
import { useRoomAction } from './useRoomAction';

export function UnavailableRoom({ goHome, message }: { goHome: () => void; message?: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    // Потеря доступа может удалить кнопку или заголовок, на которых остался фокус.
    const focused = document.activeElement;
    if (focused === document.body || !focused?.isConnected) heading.current?.focus();
  }, []);
  return (
    <section className="panel result-panel">
      <span className="section-icon">
        <CircleAlert size={25} />
      </span>
      <h1 ref={heading} tabIndex={-1}>
        Комната больше недоступна
      </h1>
      <Notice>{message}</Notice>
      <button className="button primary" onClick={goHome}>
        На главную
      </button>
    </section>
  );
}

export function VoteRecovery({
  checking,
  disabled,
  message = 'Подтверждение голоса пока не получено.',
  onRetry,
  focusOnExit,
}: {
  checking: boolean;
  disabled: boolean;
  message?: string;
  onRetry: () => void;
  focusOnExit: RefObject<HTMLElement | null>;
}) {
  const retryButton = useRef<HTMLButtonElement>(null);
  const unavailable = disabled || checking;
  useLayoutEffect(() => {
    const button = retryButton.current;
    const target = focusOnExit.current;
    return () => {
      // После сверки кнопка исчезает. Переносим фокус, только если он всё ещё на ней.
      if (document.activeElement === button && target?.isConnected) target.focus();
    };
  }, [focusOnExit]);
  return (
    <div className="resource-error">
      <p className="connection" role="status">
        {checking ? 'Проверяем, принят ли голос…' : message}
      </p>
      <button
        ref={retryButton}
        className="button secondary"
        aria-disabled={unavailable}
        onClick={() => {
          if (!unavailable) onRetry();
        }}
      >
        Повторить тот же голос
      </button>
    </div>
  );
}

export function RoomMembers({
  user,
  ownerId,
  members,
}: {
  user: User;
  ownerId: string;
  members?: readonly User[];
}) {
  // Пока нет списка участников, известен только свой профиль. По голосам нельзя
  // определить состав комнаты: в статистику не попадают те, кто ещё не голосовал.
  const visible = members ?? [user];
  return (
    <aside className="panel participants room-members" aria-label="Участники комнаты">
      <h2>
        <UsersRound size={21} /> Участники {members && <span>{members.length}</span>}
      </h2>
      <ul>
        {visible.map((member) => (
          <li key={member.id}>
            <Avatar user={member} />
            <div className="participant-name">
              <strong title={member.name}>{member.name}</strong>
              <span>{member.id === ownerId ? 'Организатор' : 'Участник'}</span>
            </div>
            {member.id === user.id && <span className="badge">Вы</span>}
          </li>
        ))}
      </ul>
      {!members && <p className="subtle">Полный список участников пока недоступен.</p>}
    </aside>
  );
}

export function RoomInvitation({
  code,
  mode,
  children,
}: {
  code: string;
  mode: Mode | null;
  children?: ReactNode;
}) {
  const [copiedCode, setCopiedCode] = useState<string>();
  const [openLinkCode, setOpenLinkCode] = useState<string>();
  const copied = copiedCode === code;
  const linkOpen = openLinkCode === code;
  const linkField = useRef<HTMLInputElement>(null);
  const { pending: sharing, run: runShare } = useRoomAction<'share'>(code);
  const { pending: copying, run: runCopy } = useRoomAction<'copy'>(code);
  const inviteLifetime = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    const controller = new AbortController();
    inviteLifetime.current = controller;
    return () => {
      controller.abort();
      inviteLifetime.current = null;
    };
  }, [code]);

  async function copy() {
    const signal = inviteLifetime.current?.signal;
    if (!signal) return;
    const result = await runCopy('copy', async () => {
      // Статус относится к текущей попытке. Два нажатия не запускают конкурирующие записи.
      setCopiedCode(undefined);
      await copyInvite(code, signal);
    });
    if (signal.aborted) return;
    if (result.status === 'succeeded') setCopiedCode(code);
    if (result.status === 'failed') setOpenLinkCode(code);
  }

  async function share() {
    const signal = inviteLifetime.current?.signal;
    if (!signal) return;
    const result = await runShare('share', async () => {
      await shareInvite(code, signal);
    });
    if (
      result.status === 'failed' &&
      !signal.aborted &&
      !(result.error instanceof DOMException && result.error.name === 'AbortError')
    ) {
      setOpenLinkCode(code);
    }
  }

  function closeLink() {
    setOpenLinkCode(undefined);
  }

  return (
    <section className="panel lobby-panel">
      <div className="invite-heading">
        <span className={'section-icon ' + (mode ?? '')}>
          <Link2 size={25} />
        </span>
        <div>
          <h2>Пригласите друзей</h2>
          <p className="subtle">Поделитесь ссылкой или продиктуйте код комнаты.</p>
        </div>
      </div>
      <div className="invite-content">
        <div className="invite-code" role="group" aria-label={'Код комнаты ' + code}>
          {Array.from(code, (character, index) => (
            <span key={index} aria-hidden="true">
              {character}
            </span>
          ))}
        </div>
        <div className="lobby-actions">
          <button
            className="button secondary"
            aria-disabled={Boolean(copying)}
            onClick={() => void copy()}
          >
            {copied ? <Check size={18} /> : <Copy size={18} />}
            {copied ? 'Скопировано' : 'Копировать ссылку'}
          </button>
          <button className="button secondary" disabled={Boolean(sharing)} onClick={() => void share()}>
            <Share2 size={18} /> Поделиться
          </button>
        </div>
      </div>
      {children}
      {linkOpen && (
        <Dialog title="Ссылка приглашения" onClose={closeLink} initialFocus={linkField}>
          <CloseButton onClose={closeLink} />
          <h2>Ссылка приглашения</h2>
          <p className="subtle dialog-lead">Скопируйте её и отправьте в беседу.</p>
          <input
            ref={linkField}
            className="share-input"
            aria-label="Ссылка на комнату"
            readOnly
            value={inviteUrl(code)}
            onFocus={(event) => event.currentTarget.select()}
          />
        </Dialog>
      )}
    </section>
  );
}

interface RoomOptionsProps {
  options: Card[];
  busy: boolean;
  onAdd: () => void;
  canRemove?: (card: Card) => boolean;
  onRemove?: (id: string) => void;
}

export function RoomOptions({ options, busy, onAdd, canRemove, onRemove }: RoomOptionsProps) {
  return (
    <section className="panel options-panel">
      <div className="options-heading">
        <h2>Свои варианты</h2>
        <button className="button secondary" onClick={onAdd} disabled={busy}>
          <Plus size={18} /> Добавить
        </button>
      </div>
      {options.length ? (
        <ul>
          {options.map((card) => (
            <li key={card.id}>
              <span>{card.title}</span>
              {canRemove?.(card) && onRemove && (
                <button
                  className="icon-button"
                  disabled={busy}
                  aria-label={'Удалить ' + card.title}
                  onClick={() => onRemove(card.id)}
                >
                  <Trash2 size={17} />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="subtle">Добавьте идею, за которую смогут проголосовать участники.</p>
      )}
    </section>
  );
}

export function WinnerCard({ card, titleId }: { card: Card; titleId?: string }) {
  return (
    <div className="winner-card">
      <CardImage card={card} />
      <div>
        <CardMeta card={card} />
        <h3 id={titleId}>{card.title}</h3>
        {card.description && <p>{card.description}</p>}
        {card.url && (
          <a className="source-link" href={card.url} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={16} />
            {cardSource(card.url).label}
          </a>
        )}
      </div>
    </div>
  );
}
