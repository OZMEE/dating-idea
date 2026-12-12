import type { RoomCreation } from './roomPaths';
import { roomsApi } from './rooms';
import { createWriteVerifier } from './verifyWrite';

const verifier = createWriteVerifier({
  found:
    'В списке есть комната с таким названием. Подтверждение записи не получено. Закройте форму, чтобы проверить список.',
  missing: 'Комнаты пока нет в списке. Проверьте позже: первая запись ещё может завершиться.',
  unavailable: 'Не удалось проверить список комнат. Попробуйте проверить позже.',
});

function roomKey(draft: RoomCreation) {
  if (draft.kind === 'standard') return JSON.stringify([draft.kind, draft.title]);
  const { genre, year_from, year_to, cuisine, radius } = draft.filters;
  // Ключ различает черновики по всем полям. Краткий список комнат содержит только название и режим для поиска.
  return JSON.stringify([
    draft.kind,
    draft.title,
    draft.mode,
    genre,
    year_from,
    year_to,
    cuisine,
    radius,
  ]);
}

export function roomCreationNeedsVerification(draft: RoomCreation) {
  return verifier.needsVerification(roomKey(draft));
}

export function createRoom(draft: RoomCreation, signal: AbortSignal, startNew = false) {
  const mode = draft.kind === 'game' ? draft.mode : null;
  const key = roomKey(draft);
  return verifier.submit({
    scope: draft.kind,
    key,
    signal,
    startNew,
    write: () => roomsApi.create(draft, signal),
    findMatch: async () => {
      const { rooms } = await roomsApi.list(signal);
      return rooms.some((room) => room.title === draft.title && room.mode === mode);
    },
  });
}
