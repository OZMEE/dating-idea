import { CalendarDays, Star, Tickets, UsersRound, Utensils, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, MouseEvent, ReactNode, RefObject } from 'react';
import type { Card, Mode, User } from './types';

const nameSegmenter =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('ru', { granularity: 'grapheme' })
    : undefined;

export const modeLabel: Record<Mode, string> = { cinema: 'Кино и сериалы', places: 'Еда и места' };
export const statusLabel = {
  lobby: 'В лобби',
  voting: 'Голосование',
  battle: 'Финальный раунд',
  finished: 'Завершена',
};
export const dateLabel = (date: string) =>
  new Date(date).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });

export function cardSource(url: string) {
  const hostname = new URL(url).hostname;
  // Сопоставляем хост, чтобы подпись совпадала для основного домена и его поддоменов.
  if (hostname === 'openstreetmap.org' || hostname.endsWith('.openstreetmap.org'))
    return { kind: 'openstreetmap', label: '© OpenStreetMap' } as const;
  if (hostname === 'kinopoisk.ru' || hostname.endsWith('.kinopoisk.ru'))
    return { kind: 'kinopoisk', label: 'Кинопоиск' } as const;
  return { kind: 'other', label: 'Открыть источник' } as const;
}

export function ModeIcon({ mode, size = 22 }: { mode: Mode | null; size?: number }) {
  if (mode === null) return <UsersRound size={size} />;
  return mode === 'cinema' ? <Tickets size={size} /> : <Utensils size={size} />;
}

function OptionalImage({ src, eager = false }: { src: string; eager?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

export function Avatar({
  user,
  size = 'normal',
}: {
  user: Pick<User, 'name' | 'avatar'>;
  size?: 'normal' | 'large' | 'small';
}) {
  const letters = user.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    // В имени одна буква или эмодзи может состоять из нескольких кодовых точек.
    .map((word) => nameSegmenter?.segment(word).containing(0)?.segment ?? Array.from(word)[0])
    .join('')
    .toUpperCase();
  return (
    <span className={'avatar avatar-' + size} aria-hidden="true">
      {letters}
      {/* Новый URL сбрасывает ошибку загрузки предыдущего изображения. */}
      {user.avatar && <OptionalImage key={user.avatar} src={user.avatar} />}
    </span>
  );
}

function hitsBackdrop({ target, currentTarget, clientX, clientY }: MouseEvent<HTMLDialogElement>) {
  if (target !== currentTarget) return false;
  const { top, right, bottom, left } = currentTarget.getBoundingClientRect();
  return clientX < left || clientX >= right || clientY < top || clientY >= bottom;
}

export function Dialog({
  title,
  children,
  onClose,
  variant = '',
  initialFocus,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  variant?: string;
  initialFocus?: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    // Поле получает фокус только после того, как браузер откроет диалог.
    initialFocus?.current?.focus();
    // Закрываем до удаления из DOM, чтобы браузер вернул фокус кнопке, открывшей окно.
    return () => dialog?.close();
  }, [initialFocus]);
  return (
    <dialog
      ref={ref}
      className={'dialog ' + variant}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        if (event.isPrimary) pressedBackdrop.current = event.button === 0 && hitsBackdrop(event);
      }}
      onPointerCancel={() => {
        pressedBackdrop.current = false;
      }}
      onClick={(event) => {
        // При выделении текста click может прийти на dialog, хотя нажатие было внутри поля.
        const dismiss = pressedBackdrop.current && hitsBackdrop(event);
        pressedBackdrop.current = false;
        if (dismiss) onClose();
      }}
    >
      <div className="dialog-content">{children}</div>
    </dialog>
  );
}

export function Notice({ children, id }: { children: ReactNode; id?: string }) {
  return children ? (
    <p id={id} className="notice" role="alert">
      {children}
    </p>
  ) : null;
}

export function CloseButton({ onClose, disabled = false }: { onClose: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      className="icon-button dialog-close"
      aria-label="Закрыть"
      onClick={onClose}
      disabled={disabled}
    >
      <X size={21} />
    </button>
  );
}

export function Empty({
  icon,
  title,
  titleRef,
  children,
}: {
  icon: ReactNode;
  title: string;
  titleRef?: RefObject<HTMLHeadingElement | null>;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h2 ref={titleRef} tabIndex={titleRef ? -1 : undefined}>
        {title}
      </h2>
      {children && <div className="empty-copy">{children}</div>}
    </div>
  );
}

export function CardImage({
  card,
  className = '',
  eager = false,
}: {
  card: Card;
  className?: string;
  eager?: boolean;
}) {
  return (
    <div className={['card-image', card.kind, className].filter(Boolean).join(' ')}>
      <ModeIcon mode={card.kind} size={34} />
      {card.image && <OptionalImage key={card.image} src={card.image} eager={eager} />}
    </div>
  );
}

export function CardMeta({ card }: { card: Card }) {
  return (
    <div className="card-meta">
      {card.rating != null && (
        <span className="rating">
          <Star size={15} fill="currentColor" /> {card.rating.toLocaleString('ru-RU')}
        </span>
      )}
      {card.year && (
        <span>
          <CalendarDays size={15} /> {card.year}
        </span>
      )}
      <span>{card.meta}</span>
    </div>
  );
}

export function submit(handler: () => void) {
  return (event: FormEvent) => {
    event.preventDefault();
    handler();
  };
}
