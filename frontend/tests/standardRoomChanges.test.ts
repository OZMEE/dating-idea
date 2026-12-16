import { expect, it } from 'vitest';
import { createStandardRoomChanges } from '../src/standardRoomChanges';
import type { StandardRoom } from '../src/standardRooms';
import { first } from './gameRoomFixture';

const room: StandardRoom = {
  id: 'room',
  owner_id: 'owner',
  title: 'Вечер',
  status: 'open',
  invite_code: 'ABC23456',
  created_at: '2026-12-01T22:00:00Z',
};

it('preserves the latest confirmed rename across delayed reads and accepts a later server rename', () => {
  const changes = createStandardRoomChanges();
  const middle = { ...room, title: 'Встреча' };
  const latest = { ...room, title: 'Киновечер' };
  changes.beginTitleWrite(room)(middle);
  changes.beginTitleWrite(middle)(latest);
  expect(changes.displayTitle(room.id, room.title)).toBe(latest.title);
  expect(changes.reconcileRoom({ ...room, deadline: '2026-12-02T00:00:00Z' })).toEqual({
    ...latest,
    deadline: '2026-12-02T00:00:00Z',
  });
  expect(changes.reconcileRoom(middle)).toEqual(latest);
  expect(changes.reconcileRoom(latest)).toEqual(latest);
  const external = { ...latest, title: 'Встреча в пятницу' };
  expect(changes.reconcileRoom(external)).toEqual(external);
});

it('keeps the confirmed title in the list cache until the list itself sees the new title', () => {
  const changes = createStandardRoomChanges();
  const saved = { ...room, title: 'Новое название' };
  changes.beginTitleWrite(room)(saved);
  expect(changes.reconcileRoom(saved)).toEqual(saved);
  expect(changes.displayTitle(room.id, room.title, 'list')).toBe(saved.title);
  expect(changes.reconcileListTitle(room.id, room.title)).toBe(saved.title);
  expect(changes.reconcileListTitle(room.id, saved.title)).toBe(saved.title);
  expect(changes.reconcileListTitle(room.id, room.title)).toBe(room.title);
});

it('keeps the room protected when the list sees the saved title first', () => {
  const changes = createStandardRoomChanges();
  const saved = { ...room, title: 'Новое название' };
  changes.beginTitleWrite(room)(saved);
  expect(changes.reconcileListTitle(room.id, saved.title)).toBe(saved.title);
  expect(changes.reconcileRoom(room)).toEqual(saved);
  expect(changes.reconcileRoom(saved)).toEqual(saved);
});

it('keeps saved options visible until the list includes their ID, then honors removal', () => {
  const changes = createStandardRoomChanges();
  const option = { ...first, kind: null };
  const other = { ...option, id: 'other' };
  changes.rememberOption(room.id, option);
  expect(changes.reconcileOptions(room.id, [other])).toEqual([other, option]);
  expect(changes.reconcileOptions(room.id, [])).toEqual([option]);
  expect(changes.reconcileOptions(room.id, [option])).toEqual([option]);
  expect(changes.reconcileOptions(room.id, [])).toEqual([]);
});
