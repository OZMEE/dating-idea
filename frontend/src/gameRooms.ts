import { z } from 'zod';
import {
  ApiError,
  assertCurrentSession,
  assertResponseIdentity,
  currentSessionScope,
  extendRetryLimit,
  openSocket,
  readRetryNotBefore,
  request,
  requestWithServerClock,
  writeOutcomeUncertain,
  type RequestOptions,
  type ServerClock,
} from './api';
import type { BattleWindow } from './battleTiming';
import { optionsPath, roomPath, type CustomOption, type GameRoomDraft } from './roomPaths';
import { roomSchema, roomSummarySchema } from './contracts';
import { normalizeInviteToken } from './invitations';
import { createOptionSaver } from './saveRoomOption';
import type { Filters, Room, Vote } from './types';

const GAME_ROOMS = '/game/rooms';
const noContent = z.undefined();
const gameRoomsSchema = z.array(roomSummarySchema);

interface GameRoomSession {
  read?: ApiError;
  write?: ApiError;
  snapshot?: GameRoomSnapshot & { battleWindow?: BattleWindow };
}

const roomSessions = new WeakMap<object, Map<string, GameRoomSession>>();

export function gameRoomSession(id: string): GameRoomSession {
  // Снимок и паузы сервера относятся к комнате в текущей сессии и переживают смену экранов.
  const scope = currentSessionScope();
  const rooms = roomSessions.get(scope) ?? new Map<string, GameRoomSession>();
  const state = rooms.get(id) ?? {};
  rooms.set(id, state);
  roomSessions.set(scope, rooms);
  return state;
}

export interface GameRoomSnapshot {
  room: Room;
  clock?: ServerClock;
}

async function readSnapshot(
  path: string,
  options: RequestOptions,
  roomId?: string,
): Promise<GameRoomSnapshot> {
  const { data: room, clock } = await requestWithServerClock(path, roomSchema, options);
  // Запросы к известной комнате должны вернуть её же, как и снимки из WebSocket.
  if (roomId !== undefined) assertResponseIdentity(path, roomId, room.id);
  return { room, clock };
}

function readRoom(id: string, options: RequestOptions, suffix = '') {
  return readSnapshot(roomPath(GAME_ROOMS, id) + suffix, options, id);
}

export const gameRooms = {
  async list(signal?: AbortSignal, previousClock?: ServerClock) {
    const { data: rooms, clock } = await requestWithServerClock(GAME_ROOMS, gameRoomsSchema, {
      signal,
      previousClock,
    });
    return { rooms, clock: clock ?? previousClock };
  },
  create: (draft: GameRoomDraft, signal?: AbortSignal) =>
    readSnapshot(GAME_ROOMS, { method: 'POST', body: draft, signal }),
  async join(code: string, signal?: AbortSignal): Promise<GameRoomSnapshot> {
    const scope = currentSessionScope();
    const path = GAME_ROOMS + '/join';
    const inviteCode = normalizeInviteToken(code);
    const snapshot = await readSnapshot(path, {
      method: 'POST',
      body: { invite_code: inviteCode },
      signal,
    }).catch(async (error: unknown) => {
      assertCurrentSession(scope, signal);
      const membershipMayExist =
        writeOutcomeUncertain(error) || (error instanceof ApiError && [400, 409].includes(error.status));
      if (!membershipMayExist || readRetryNotBefore(error) > performance.now()) throw error;
      // Подтверждаем участие через список и загружаем полный снимок без повторной записи.
      const { rooms, clock } = await gameRooms.list(signal);
      assertCurrentSession(scope, signal);
      const existing = rooms.find((room) => room.invite_code === inviteCode);
      if (!existing) throw error;
      const opened = await gameRooms.get(existing.id, signal, clock);
      return { room: opened.room, clock: opened.clock ?? clock };
    });
    assertCurrentSession(scope, signal);
    assertResponseIdentity(path, inviteCode, snapshot.room.invite_code);
    return snapshot;
  },
  async get(id: string, signal?: AbortSignal, previousClock?: ServerClock) {
    signal?.throwIfAborted();
    const limits = gameRoomSession(id);
    if (limits.read && readRetryNotBefore(limits.read) > performance.now()) throw limits.read;
    try {
      return await readRoom(id, { signal, previousClock });
    } catch (error) {
      if (!signal?.aborted) limits.read = extendRetryLimit(limits.read, error);
      throw error;
    }
  },
  connect: (id: string) => openSocket(roomPath(GAME_ROOMS, id) + '/live'),
  ready: (id: string, ready: boolean) => readRoom(id, { method: 'POST', body: { ready } }, '/ready'),
  start: (id: string, coordinates: { latitude?: number; longitude?: number }) =>
    readRoom(id, { method: 'POST', body: coordinates }, '/start'),
  vote: (id: string, optionId: string, vote: Vote) =>
    readRoom(id, { method: 'PATCH', body: { option_id: optionId, vote } }, '/swipes'),
  choose: (id: string, round: number, optionId: string) =>
    readRoom(id, { method: 'POST', body: { round, option_id: optionId } }, '/battle'),
  update: (id: string, title: string, filters: Filters) =>
    readRoom(id, { method: 'PATCH', body: { title, filters } }),
  addOption: (id: string, option: CustomOption) =>
    request(optionsPath(GAME_ROOMS, id), z.object({ id: z.string() }), { method: 'POST', body: option }),
  removeOption: (id: string, optionId: string) =>
    request(optionsPath(GAME_ROOMS, id, optionId), noContent, { method: 'DELETE' }),
  removeParticipant: (id: string, participantId: string) =>
    request(roomPath(GAME_ROOMS, id) + '/participants/' + encodeURIComponent(participantId), noContent, {
      method: 'DELETE',
    }),
};

export const gameOptionSaver = createOptionSaver((id, option) => gameRooms.addOption(id, option));
