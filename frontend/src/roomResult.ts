import type { RoomSummary } from './types';

type RoomResult = Pick<RoomSummary, 'finished_at' | 'reason' | 'winner'>;

export function retainRoomResult<T extends RoomResult>(room: T, confirmed: RoomResult): T {
  const finished_at = room.finished_at ?? confirmed.finished_at;
  const winner = !room.winner && confirmed.winner ? confirmed.winner : room.winner;
  let reason = room.reason;
  // Отсутствие результата в позднем снимке не отменяет уже показанного победителя.
  if (!room.winner && confirmed.winner) {
    reason = confirmed.reason ?? (reason === 'empty' ? null : reason);
  } else if (winner?.id === confirmed.winner?.id) {
    reason ??= confirmed.reason;
  }
  if (finished_at === room.finished_at && winner === room.winner && reason === room.reason) return room;
  return { ...room, finished_at, reason, winner };
}
