import type { Battle, Room } from '../src/types';

export const owner = { id: 'owner', name: 'Организатор', username: 'owner', avatar: null };
export const initialRoom: Exclude<Room, { status: 'battle' }> = {
  id: 'room',
  title: 'Вечер',
  invite_code: 'ABC234',
  mode: 'cinema',
  status: 'lobby',
  revision: 1,
  created_at: '2026-12-01T10:00:00Z',
  finished_at: null,
  participant_count: 1,
  winner: null,
  reason: null,
  owner_id: 'owner',
  participants: [],
  filters: { genre: '', year_from: 1900, year_to: 2026, radius: 1500, cuisine: '' },
  custom_options: [],
  deck: [],
  total: 0,
  done: 0,
  superlike_used: false,
  battle: null,
};
export const first: Room['deck'][number] = {
  id: 'option',
  title: 'Вариант',
  description: '',
  kind: 'cinema',
  image: null,
  tags: [],
  meta: '',
};
export const battle: Battle = {
  round: 1,
  pair: [first, { ...first, id: 'second', title: 'Второй вариант' }],
  ends_at: '2026-12-01T10:00:25Z',
  choice: null,
};
