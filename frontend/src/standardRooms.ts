import { z } from 'zod';
import {
  ApiError,
  ApiContractError,
  assertCurrentSession,
  assertResponseIdentity,
  currentSessionScope,
  readRetryNotBefore,
  request,
  requestWithServerClock,
  serverNow,
  writeOutcomeUncertain,
  type RequestOptions,
  type ServerClock,
} from './api';
import { deviceClock, estimatedTimeRemaining, utcDateTimeSchema } from './dates';
import { inviteCodeSchema } from './contracts';
import { normalizeInviteToken } from './invitations';
import { optionsPath, roomPath, type CustomOption } from './roomPaths';
import { createOptionSaver, type SaveOptions } from './saveRoomOption';
import type { Card, RoomSummary, Vote } from './types';

const STANDARD_ROOMS = '/rooms';
export const DEADLINE_RECHECK_MS = 30_000;
type StandardClosure = 'closed' | 'rejected' | { deadline: string; rejected?: boolean };
const confirmedClosedRooms = new WeakMap<object, Map<string, StandardClosure>>();
// Контракт develop передаёт эти отказы в detail. Сопоставление текста изолировано в адаптере стандартных комнат.
const legacyClosedResponseDetails = new Set([
  'Комната закрыта, или срок голосование истёк',
  'Комната закрыта для вступления',
  'Нельзя добавлять варианты в закрытую комнату',
  'Нельзя изменять закрытую комнату',
  'Комната уже закрыта',
]);

const standardRoomSchema = z.object({
  id: z.string().min(1),
  owner_id: z.string().min(1),
  title: z.string(),
  status: z.enum(['open', 'closed']),
  invite_code: inviteCodeSchema,
  created_at: utcDateTimeSchema,
  deadline: utcDateTimeSchema.nullish(),
});

const optionSchema = z.object({
  id: z.string().min(1),
  room_id: z.string().min(1),
  title: z.string(),
  description: z.string(),
});
const optionsSchema = z.array(optionSchema);
const resultsSchema = z.object({
  room_id: z.string().min(1),
  winner: z
    .object({ option_id: z.string().min(1), title: z.string(), description: z.string() })
    .nullable(),
});
const voteSchema = z.object({
  option_id: z.string().min(1),
  vote: z.enum(['like', 'dislike', 'yes', 'no']),
  created_at: utcDateTimeSchema.optional(),
});
const standardRoomsSchema = z.array(standardRoomSchema);

export type StandardRoom = z.infer<typeof standardRoomSchema>;
export type StandardVote = Extract<Vote, 'like' | 'pass'>;
export interface StandardRoomSnapshot {
  data: StandardRoom;
  clock?: ServerClock;
}

function toStandardSummary(room: StandardRoom, finished: boolean, scope: object): RoomSummary {
  return {
    id: room.id,
    title: room.title,
    invite_code: room.invite_code,
    status: finished ? 'finished' : 'lobby',
    created_at: room.created_at,
    finished_at: finished ? standardFinishedAt(room, scope) : null,
    mode: null,
    participant_count: null,
    reason: null,
  };
}

function rememberClosure(id: string, closure: StandardClosure, scope = currentSessionScope()) {
  const rooms = confirmedClosedRooms.get(scope);
  if (rooms) rooms.set(id, closure);
  else confirmedClosedRooms.set(scope, new Map([[id, closure]]));
}

function knownClosure(room: StandardRoom, scope = currentSessionScope()) {
  const closure = confirmedClosedRooms.get(scope)?.get(room.id);
  // Дедлайн можно изменить, пока комната открыта. Учитываем время, подтверждённое для текущего срока.
  if (typeof closure !== 'object' || closure.deadline === room.deadline) return closure;
  return closure.rejected ? 'rejected' : undefined;
}

export function standardFinishedAt(room: StandardRoom, scope?: object) {
  const closure = knownClosure(room, scope);
  // При ручном закрытии и общем отказе сервер не возвращает время завершения.
  return typeof closure === 'object' ? closure.deadline : null;
}

export function rememberStandardRoomClosed(id: string, scope?: object) {
  rememberClosure(id, 'closed', scope);
}

export function confirmStandardRoomClosed(id: string, error: unknown, scope = currentSessionScope()) {
  if (
    !(error instanceof ApiError) ||
    error.status !== 400 ||
    !legacyClosedResponseDetails.has(error.message)
  ) {
    return false;
  }
  const known = confirmedClosedRooms.get(scope)?.get(id);
  if (!known) rememberClosure(id, 'rejected', scope);
  else if (typeof known === 'object' && !known.rejected)
    rememberClosure(id, { ...known, rejected: true }, scope);
  return true;
}

export function standardRoomFinished(room: StandardRoom, clock?: ServerClock) {
  return (
    room.status === 'closed' || Boolean(knownClosure(room)) || standardTimeRemaining(room, clock) <= 0
  );
}

export function observeStandardRoom(room: StandardRoom, clock: ServerClock | undefined, scope: object) {
  if (room.status === 'closed') {
    rememberStandardRoomClosed(room.id, scope);
    return true;
  }
  const closure = knownClosure(room, scope);
  if (closure === 'closed' || typeof closure === 'object') return true;
  if (!room.deadline || standardTimeRemaining(room, clock) > 0) return closure === 'rejected';
  // Запоминаем завершение после принятого ответа. Следующий ответ может прийти без Date.
  rememberClosure(room.id, { deadline: room.deadline, rejected: closure === 'rejected' }, scope);
  return true;
}

export function standardTimeRemaining(room: StandardRoom, clock?: ServerClock, monotonicTime?: number) {
  // Дедлайн сверяется по серверному времени. Состояние из ответа на действие учитывает standardRoomFinished.
  return room.deadline && clock ? Date.parse(room.deadline) - serverNow(clock, monotonicTime) : Infinity;
}

export function estimatedDeadlineCheckDelay(remaining: number) {
  // Пока нет Date, ограничиваем ожидание, чтобы отстающие часы устройства не откладывали сверку.
  return remaining > 0 ? Math.min(remaining, DEADLINE_RECHECK_MS) : DEADLINE_RECHECK_MS;
}

export function standardOptionCard({ id, title, description }: CustomOption & { id: string }): Card {
  return { id, title, description, kind: null, image: null, tags: [], meta: 'Свой вариант' };
}

async function readRoom(
  id: string,
  options: RequestOptions,
  suffix = '',
): Promise<StandardRoomSnapshot> {
  const path = roomPath(STANDARD_ROOMS, id) + suffix;
  const snapshot = await requestWithServerClock(path, standardRoomSchema, options);
  assertResponseIdentity(path, id, snapshot.data.id);
  return snapshot;
}

async function readCards(path: string, roomId: string, options: RequestOptions) {
  const cards = await request(path, optionsSchema, options);
  return cards.map((option) => {
    assertResponseIdentity(path, roomId, option.room_id);
    return standardOptionCard(option);
  });
}

export const standardRooms = {
  async list(signal?: AbortSignal, { previousClock }: { previousClock?: ServerClock } = {}) {
    const scope = currentSessionScope();
    const { data, clock: responseClock } = await requestWithServerClock(
      STANDARD_ROOMS,
      standardRoomsSchema,
      {
        signal,
        previousClock,
      },
    );
    signal?.throwIfAborted();
    const clock = responseClock ?? previousClock;
    const localClock = deviceClock();
    const now = localClock.measuredAt;
    let remaining = Infinity;
    const rooms = data.map((room) => {
      const finished = observeStandardRoom(room, clock, scope);
      if (!finished && room.deadline) {
        const time = clock
          ? standardTimeRemaining(room, clock, now)
          : estimatedTimeRemaining(room.deadline, localClock, now);
        // Локальная оценка определяет время сверки списка. Статус завершения подтверждает сервер.
        remaining = Math.min(remaining, clock ? time : estimatedDeadlineCheckDelay(time));
      }
      return toStandardSummary(room, finished, scope);
    });
    return { rooms, clock, refreshAt: Number.isFinite(remaining) ? now + remaining : undefined };
  },
  create: (title: string, signal?: AbortSignal) =>
    requestWithServerClock(STANDARD_ROOMS, standardRoomSchema, {
      method: 'POST',
      body: { title },
      signal,
    }),
  async join(code: string, signal?: AbortSignal): Promise<StandardRoomSnapshot> {
    const scope = currentSessionScope();
    const path = STANDARD_ROOMS + '/participants/join';
    const inviteCode = normalizeInviteToken(code);
    try {
      const snapshot = await requestWithServerClock(path, standardRoomSchema, {
        method: 'POST',
        body: { invite_code: inviteCode },
        signal,
      });
      assertCurrentSession(scope, signal);
      assertResponseIdentity(path, inviteCode, snapshot.data.invite_code);
      return snapshot;
    } catch (error) {
      assertCurrentSession(scope, signal);
      const membershipMayExist =
        (error instanceof ApiError && error.status === 400) || writeOutcomeUncertain(error);
      if (!membershipMayExist || readRetryNotBefore(error) > performance.now()) throw error;
      // Повторный вход может быть отклонён, а ответ на первый вход может потеряться. Проверяем участие чтением.
      const { data: membership, clock } = await requestWithServerClock(
        STANDARD_ROOMS,
        standardRoomsSchema,
        { signal },
      );
      assertCurrentSession(scope, signal);
      const existing = membership.find((room) => room.invite_code === inviteCode);
      if (existing) {
        const closed = confirmStandardRoomClosed(existing.id, error, scope);
        return { data: closed ? { ...existing, status: 'closed' } : existing, clock };
      }
      throw error;
    }
  },
  readBoardRoom: (id: string, signal?: AbortSignal, previousClock?: ServerClock) =>
    readRoom(id, { signal, previousClock }),
  options: (id: string, signal?: AbortSignal, previousClock?: ServerClock) =>
    readCards(optionsPath(STANDARD_ROOMS, id), id, { signal, previousClock }),
  async votes(
    id: string,
    signal?: AbortSignal,
    previousClock?: ServerClock,
  ): Promise<ReadonlyMap<string, StandardVote>> {
    const votes = await request(roomPath(STANDARD_ROOMS, id) + '/me', z.array(voteSchema), {
      signal,
      previousClock,
    });
    // У /me нет гарантированного порядка. Map сохранит порядок от новых свайпов к старым.
    votes.sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
    return new Map(
      votes.map(({ option_id, vote }) => [
        option_id,
        vote === 'like' || vote === 'yes' ? 'like' : 'pass',
      ]),
    );
  },
  async winner(id: string, signal?: AbortSignal, previousClock?: ServerClock) {
    const path = roomPath(STANDARD_ROOMS, id) + '/results';
    const { room_id, winner } = await request(path, resultsSchema, { signal, previousClock });
    assertResponseIdentity(path, id, room_id);
    return winner
      ? standardOptionCard({
          id: winner.option_id,
          title: winner.title,
          description: winner.description,
        })
      : null;
  },
  async addOption(id: string, option: CustomOption) {
    const path = optionsPath(STANDARD_ROOMS, id);
    const saved = await request(path, optionSchema, { method: 'POST', body: option });
    assertResponseIdentity(path, id, saved.room_id);
    return saved;
  },
  update: async (id: string, title: string) =>
    (await readRoom(id, { method: 'PATCH', body: { title } })).data,
  close: async (id: string) => (await readRoom(id, { method: 'POST' }, '/close')).data,
  async vote(id: string, optionId: string, vote: StandardVote) {
    const path = roomPath(STANDARD_ROOMS, id) + '/swipes';
    const sentVote = vote === 'pass' ? 'dislike' : 'like';
    const saved = await request(path, voteSchema, {
      method: 'PATCH',
      body: { option_id: optionId, vote: sentVote },
    });
    assertResponseIdentity(path, optionId, saved.option_id);
    if (saved.vote !== sentVote) throw new ApiContractError(path);
    return saved;
  },
};

const standardOptionVerifier = createOptionSaver((id, option) => standardRooms.addOption(id, option));

export const standardOptionSaver = {
  needsVerification: standardOptionVerifier.needsVerification,
  save(
    id: string,
    option: CustomOption,
    options: SaveOptions & { addOption?: typeof standardRooms.addOption } = {},
  ) {
    return standardOptionVerifier.save(id, option, {
      ...options,
      readOptions: () => standardRooms.options(id, options.signal),
    });
  },
};
