import { Ban, Check, Heart, Sparkles, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import type { Card, Vote } from './types';
import { CardImage, CardMeta, cardSource, Dialog, Empty } from './ui';
import type { RoomActionResult } from './useRoomAction';

const SWIPE_THRESHOLD_PX = 85;
const STAMP_THRESHOLD_PX = 35;
const EXIT_ANIMATION_MS = 240;

interface SwipeDeckProps {
  deck: Card[];
  done: number;
  total: number;
  busy: boolean;
  weightedVoting?: boolean;
  superlikeUsed?: boolean;
  onVote: (card: Card, vote: Vote) => Promise<RoomActionResult>;
}

interface ExitCard {
  card: Card;
  vote: Vote;
  offset: number;
}

export function SwipeDeck({
  deck,
  done,
  total,
  busy,
  weightedVoting = false,
  superlikeUsed = false,
  onVote,
}: SwipeDeckProps) {
  const [dragging, setDragging] = useState<{ cardId: string; offset: number }>();
  const [exit, setExit] = useState<ExitCard>();
  const [submitting, setSubmitting] = useState(false);
  const [veto, setVeto] = useState<string>();
  const pointer = useRef<{ cardId: string; id: number; x: number; y: number } | null>(null);
  const votePending = useRef(false);
  const mounted = useRef(false);
  const focusInDeck = useRef(false);
  const completionHeading = useRef<HTMLHeadingElement>(null);
  const currentCard = deck[0];
  const cardId = currentCard?.id;
  const visibleCard = exit?.card ?? currentCard;
  const sourceUrl = visibleCard?.url;
  const source = useMemo(() => (sourceUrl ? cardSource(sourceUrl) : undefined), [sourceUrl]);
  const complete = !visibleCard;
  const offset = dragging && dragging.cardId === cardId ? dragging.offset : 0;
  const cancelDrag = useCallback(() => {
    pointer.current = null;
    setDragging(undefined);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    // Удаление последней карточки убирает кнопки. Переносим фокус, если он ещё был в колоде.
    if (complete && focusInDeck.current && document.activeElement === document.body) {
      completionHeading.current?.focus();
    }
  }, [complete]);

  useLayoutEffect(() => {
    // Жест и подтверждение действуют только для той карточки, с которой начал работать пользователь.
    const active = pointer.current;
    if (active && (busy || active.cardId !== cardId)) cancelDrag();
    if (veto && veto !== cardId) setVeto(undefined);
  }, [busy, cancelDrag, cardId, veto]);

  function choose(vote: Vote, exitOffset = offset) {
    if (!currentCard || busy || votePending.current || (vote === 'superlike' && superlikeUsed)) return;
    votePending.current = true;
    setSubmitting(true);
    setVeto(undefined);
    cancelDrag();

    // У анимации и запроса разная длительность. Статус остаётся видимым, пока API принимает голос.
    const request = onVote(currentCard, vote).finally(() => {
      if (mounted.current) setSubmitting(false);
    });
    const animate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (animate) setExit({ card: currentCard, vote, offset: exitOffset });
    const animation = animate
      ? new Promise<void>((resolve) => setTimeout(resolve, EXIT_ANIMATION_MS))
      : Promise.resolve();
    void request
      .then(
        (result) => (result.status === 'succeeded' ? animation : undefined),
        () => undefined,
      )
      .finally(() => {
        votePending.current = false;
        if (mounted.current) setExit(undefined);
      });
  }

  function dragStart(event: PointerEvent<HTMLElement>) {
    if (!currentCard || busy || votePending.current || !event.isPrimary || event.button !== 0) return;
    pointer.current = {
      cardId: currentCard.id,
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    };
    setDragging(undefined);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function drag(event: PointerEvent<HTMLElement>) {
    const start = pointer.current;
    if (start?.id !== event.pointerId || start.cardId !== currentCard?.id) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    // Если жест стал вертикальным, возвращаем карточку на место и убираем метку голоса.
    setDragging(Math.abs(dx) > Math.abs(dy) ? { cardId: start.cardId, offset: dx } : undefined);
  }

  function cancelPointer(event: PointerEvent<HTMLElement>) {
    if (pointer.current?.id === event.pointerId) cancelDrag();
  }

  function dragEnd(event: PointerEvent<HTMLElement>) {
    const start = pointer.current;
    if (start?.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    cancelDrag();
    // Пока пользователь тянет карточку, другой участник может убрать её вето.
    if (
      start.cardId === currentCard?.id &&
      Math.abs(dx) > SWIPE_THRESHOLD_PX &&
      Math.abs(dx) > Math.abs(dy)
    )
      choose(dx > 0 ? 'like' : 'pass', dx);
  }

  function keyboardVote(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      if (!event.repeat) choose(event.key === 'ArrowRight' ? 'like' : 'pass');
    }
  }

  const disabled = busy || submitting || Boolean(exit);
  const displacement = exit?.offset ?? offset;
  const style = {
    '--swipe-x': `${displacement}px`,
    '--swipe-angle': `${Math.max(-15, Math.min(15, displacement / 14))}deg`,
    '--swipe-exit-duration': `${EXIT_ANIMATION_MS}ms`,
  } as CSSProperties;

  return (
    <section
      className="voting-stack"
      aria-labelledby={visibleCard ? 'deck-title' : undefined}
      onFocus={() => {
        focusInDeck.current = true;
      }}
      onBlur={(event) => {
        focusInDeck.current = event.currentTarget.contains(event.relatedTarget);
      }}
    >
      <div className="swipe-announcement visually-hidden" role="status">
        {complete && 'Вы проголосовали'}
      </div>
      {visibleCard ? (
        <>
          <div className="deck-progress">
            <h2 id="deck-title">Голосование</h2>
            <span>
              {Math.min(done + 1, total)} из {total}
            </span>
            <progress
              className="progress-meter"
              value={done}
              max={total}
              aria-label="Прогресс голосования"
            />
          </div>
          {/* Фокус остаётся на колоде, даже когда React заменяет карточку по ключу. */}
          <div
            className="swipe-stage"
            role="group"
            tabIndex={0}
            aria-label={visibleCard.title + '. Стрелка влево — пропуск, вправо — лайк.'}
            onKeyDown={keyboardVote}
          >
            <article
              key={visibleCard.id}
              className={'swipe-card panel' + (exit ? ' swipe-exit-' + exit.vote : '')}
              style={style}
              data-dragging={offset !== 0 && !exit ? '' : undefined}
              onPointerDown={dragStart}
              onPointerMove={drag}
              onPointerUp={dragEnd}
              onPointerCancel={cancelPointer}
              onLostPointerCapture={cancelPointer}
            >
              <CardImage card={visibleCard} eager />
              {Math.abs(displacement) > STAMP_THRESHOLD_PX && (
                <span className={'swipe-stamp ' + (displacement > 0 ? 'positive' : 'negative')}>
                  {displacement > 0 ? 'ЛАЙК' : 'ПРОПУСК'}
                </span>
              )}
              <div className="swipe-content">
                <CardMeta card={visibleCard} />
                <h3>{visibleCard.title}</h3>
                {visibleCard.description && <p>{visibleCard.description}</p>}
                {visibleCard.tags.length > 0 && (
                  <div className="tags">
                    {visibleCard.tags.map((tag) => (
                      <span className="badge" key={tag}>
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </article>
            {submitting && (
              <p className="swipe-status" role="status">
                Отправляем голос…
              </p>
            )}
          </div>
          {/* aria-disabled сохраняет фокус на кнопке. Обработчики блокируют повторную отправку. */}
          <div className={'vote-actions' + (weightedVoting ? '' : ' simple')}>
            <button className="vote-button pass" aria-disabled={disabled} onClick={() => choose('pass')}>
              <X size={25} />
              <span>Пропуск</span>
            </button>
            {weightedVoting && (
              <>
                <button
                  className="vote-button veto"
                  aria-disabled={disabled}
                  onClick={() => {
                    if (!disabled && !votePending.current) setVeto(visibleCard.id);
                  }}
                >
                  <Ban size={23} />
                  <span>Вето</span>
                </button>
                <button
                  className="vote-button super"
                  aria-disabled={disabled || superlikeUsed}
                  onClick={() => choose('superlike')}
                  title={superlikeUsed ? 'Суперлайк использован' : 'Один суперлайк за игру · +3'}
                >
                  <Sparkles size={24} />
                  <span>Суперлайк</span>
                </button>
              </>
            )}
            <button className="vote-button like" aria-disabled={disabled} onClick={() => choose('like')}>
              <Heart size={25} />
              <span>Лайк</span>
            </button>
          </div>
          {sourceUrl && source?.kind === 'openstreetmap' && (
            <a className="source-link" href={sourceUrl} target="_blank" rel="noopener noreferrer">
              {source.label}
            </a>
          )}
          {veto && veto === currentCard?.id && (
            <Dialog title="Наложить вето" onClose={() => setVeto(undefined)}>
              <h2>Наложить вето?</h2>
              <p className="subtle dialog-lead">
                «{currentCard.title}» исчезнет из колоды у всех участников.
              </p>
              <div className="dialog-actions">
                <button className="button secondary" onClick={() => setVeto(undefined)}>
                  Отмена
                </button>
                <button className="button danger" onClick={() => choose('veto')}>
                  <Ban size={18} /> Наложить вето
                </button>
              </div>
            </Dialog>
          )}
        </>
      ) : (
        <Empty icon={<Check size={27} />} title="Вы проголосовали" titleRef={completionHeading}>
          Осталось дождаться выбора друзей.
        </Empty>
      )}
    </section>
  );
}
