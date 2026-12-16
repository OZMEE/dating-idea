import type { ServerClock } from './api';
import { gameRooms, type GameRoomSnapshot } from './gameRooms';
import type { RoomCreation } from './roomPaths';
import { standardRooms, type StandardRoomSnapshot } from './standardRooms';
import type { GameRoomSummary, RoomSummary } from './types';

// По умолчанию используем контракт develop. Игровой API включается при сборке.
export const gameRoomsEnabled = import.meta.env.VITE_ROOM_API === 'game';

export type OpenRoom =
  | { kind: 'standard'; room: StandardRoomSnapshot['data']; clock?: StandardRoomSnapshot['clock'] }
  | ({ kind: 'game' } & GameRoomSnapshot);

function fromStandard(snapshot: StandardRoomSnapshot): OpenRoom {
  return { kind: 'standard', room: snapshot.data, clock: snapshot.clock };
}

export const roomsApi = {
  async list(
    signal: AbortSignal,
    options?: { previousClock?: ServerClock },
  ): Promise<{ rooms: (RoomSummary | GameRoomSummary)[]; refreshAt?: number; clock?: ServerClock }> {
    return gameRoomsEnabled
      ? gameRooms.list(signal, options?.previousClock)
      : standardRooms.list(signal, options);
  },
  async create(draft: RoomCreation, signal?: AbortSignal): Promise<OpenRoom> {
    if (draft.kind === 'standard') {
      return fromStandard(await standardRooms.create(draft.title, signal));
    }
    const { kind, ...body } = draft;
    return { kind, ...(await gameRooms.create(body, signal)) };
  },
  async get(id: string, signal?: AbortSignal): Promise<OpenRoom> {
    return gameRoomsEnabled
      ? { kind: 'game', ...(await gameRooms.get(id, signal)) }
      : fromStandard(await standardRooms.readBoardRoom(id, signal));
  },
  async join(code: string, signal?: AbortSignal): Promise<OpenRoom> {
    return gameRoomsEnabled
      ? { kind: 'game', ...(await gameRooms.join(code, signal)) }
      : fromStandard(await standardRooms.join(code, signal));
  },
};
