import { expect, it, vi } from 'vitest';
import { ApiContractError, setAccessToken } from '../src/api';
import { profileSchema } from '../src/contracts';
import { gameRooms } from '../src/gameRooms';
import type { Battle, Room } from '../src/types';
import { decodeRoomSnapshot } from '../src/useGameRoomConnection';
import { battle, first, initialRoom, owner } from './gameRoomFixture';

it.each([
  ['/images/avatar.webp', true],
  ['https://cdn.example.test/avatar.webp', true],
  ['//cdn.example.test/avatar.webp', false],
  ['/\\cdn.example.test/avatar.webp', false],
  ['/\t/cdn.example.test/avatar.webp', false],
])('validates image addresses against the local path or HTTPS contract (%j)', (avatar, valid) => {
  expect(profileSchema.safeParse({ ...owner, avatar }).success).toBe(valid);
  const payload = JSON.stringify({ ...initialRoom, custom_options: [{ ...first, image: avatar }] });
  expect(decodeRoomSnapshot(payload, initialRoom.id).ok).toBe(valid);
});

it('rejects snapshots for another room in HTTP reads and mutations', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(initialRoom));
  try {
    await expect(gameRooms.get('other')).rejects.toBeInstanceOf(ApiContractError);
    await expect(gameRooms.ready('other', true)).rejects.toBeInstanceOf(ApiContractError);
    await expect(gameRooms.get(initialRoom.id)).resolves.toMatchObject({ room: { id: initialRoom.id } });
  } finally {
    vi.restoreAllMocks();
  }
});

it('holds detail requests during a room pause and isolates the pause by room and session', async () => {
  const limitedRoom = { ...initialRoom, id: 'limited-room' };
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({}, { status: 429, headers: { 'Retry-After': '30' } }))
    .mockResolvedValueOnce(Response.json(initialRoom))
    .mockResolvedValueOnce(Response.json(limitedRoom));
  try {
    setAccessToken('first-session');
    await expect(gameRooms.get(limitedRoom.id)).rejects.toMatchObject({ status: 429 });
    await expect(gameRooms.get(limitedRoom.id)).rejects.toMatchObject({ status: 429 });
    expect(fetch).toHaveBeenCalledOnce();
    await expect(gameRooms.get(initialRoom.id)).resolves.toMatchObject({ room: { id: initialRoom.id } });
    setAccessToken('second-session');
    await expect(gameRooms.get(limitedRoom.id)).resolves.toMatchObject({ room: { id: limitedRoom.id } });
    expect(fetch).toHaveBeenCalledTimes(3);
  } finally {
    setAccessToken('');
    vi.restoreAllMocks();
  }
});

it('rejects a game invitation response that refers to a different code', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(initialRoom));
  try {
    await expect(gameRooms.join('DEF234')).rejects.toBeInstanceOf(ApiContractError);
    await expect(gameRooms.join(' abc234 ')).resolves.toMatchObject({ room: { id: initialRoom.id } });
    expect(fetch).toHaveBeenLastCalledWith(
      '/api/v1/game/rooms/join',
      expect.objectContaining({ body: '{"invite_code":"ABC234"}' }),
    );
  } finally {
    vi.restoreAllMocks();
  }
});

it.each(['network', 'already joined', 'missing', 'wrong invite', 'forbidden', 'retry after'] as const)(
  'checks a game invitation after an uncertain or duplicate join (%s)',
  async (outcome) => {
    const listed = { ...initialRoom, revision: 3 };
    const member = { id: owner.id, name: owner.name, avatar: owner.avatar, status: 'ready' };
    const full = { ...listed, participants: [member], custom_options: [first] };
    const fetch = vi.spyOn(globalThis, 'fetch');
    if (outcome === 'already joined') {
      fetch.mockResolvedValueOnce(Response.json({ detail: 'Вы уже участник.' }, { status: 409 }));
    } else if (outcome === 'forbidden' || outcome === 'retry after') {
      fetch.mockResolvedValueOnce(
        Response.json(
          { detail: 'Вход недоступен.' },
          {
            status: outcome === 'forbidden' ? 403 : 503,
            headers: outcome === 'retry after' ? { 'Retry-After': '30' } : undefined,
          },
        ),
      );
    } else {
      fetch.mockRejectedValueOnce(new TypeError('Ответ потерян.'));
    }
    fetch.mockResolvedValueOnce(
      Response.json(outcome === 'missing' ? [] : [listed], {
        headers: { Date: 'Tue, 01 Dec 2026 10:00:00 GMT' },
      }),
    );
    fetch.mockResolvedValueOnce(
      Response.json(outcome === 'wrong invite' ? { ...full, invite_code: 'XYZ234' } : full),
    );
    try {
      const join = gameRooms.join('abc234', new AbortController().signal);
      if (outcome === 'missing') await expect(join).rejects.toThrow('Не удалось связаться с сервером');
      else if (outcome === 'wrong invite') await expect(join).rejects.toBeInstanceOf(ApiContractError);
      else if (outcome === 'forbidden' || outcome === 'retry after')
        await expect(join).rejects.toThrow('Вход недоступен.');
      else
        await expect(join).resolves.toMatchObject({
          room: {
            id: full.id,
            invite_code: full.invite_code,
            participants: full.participants,
            custom_options: full.custom_options,
          },
          clock: { time: Date.parse('2026-12-01T10:00:00Z') },
        });
      expect(fetch.mock.calls.map(([url, options]) => [url, options?.method])).toEqual([
        ['/api/v1/game/rooms/join', 'POST'],
        ...(outcome === 'forbidden' || outcome === 'retry after' ? [] : [['/api/v1/game/rooms', 'GET']]),
        ...(outcome === 'network' || outcome === 'already joined' || outcome === 'wrong invite'
          ? [['/api/v1/game/rooms/' + initialRoom.id, 'GET']]
          : []),
      ]);
    } finally {
      vi.restoreAllMocks();
    }
  },
);

it('rejects an HTTP battle snapshot with a choice outside the pair', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({
      ...initialRoom,
      status: 'battle',
      battle: { ...battle, choice: 'unknown' },
    }),
  );
  try {
    await expect(gameRooms.get(initialRoom.id)).rejects.toBeInstanceOf(ApiContractError);
  } finally {
    vi.restoreAllMocks();
  }
});

it('rejects a battle that places the same option on both sides', async () => {
  const duplicate = {
    ...initialRoom,
    status: 'battle',
    battle: { ...battle, pair: [first, { ...first, title: 'Другая подпись' }] },
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(duplicate));
  try {
    expect(decodeRoomSnapshot(JSON.stringify(duplicate), initialRoom.id)).toMatchObject({
      ok: false,
      issues: [{ path: ['battle', 'pair'] }],
    });
    await expect(gameRooms.get(initialRoom.id)).rejects.toBeInstanceOf(ApiContractError);
  } finally {
    vi.restoreAllMocks();
  }
});

it('requires a mode for cards received from the game API', () => {
  const card = { id: 'option', title: 'Вариант', description: '', image: null, tags: [], meta: '' };
  const snapshot = (kind: 'cinema' | null) =>
    JSON.stringify({ ...initialRoom, custom_options: [{ ...card, kind }] });
  expect(decodeRoomSnapshot(snapshot('cinema'), initialRoom.id)).toMatchObject({
    ok: true,
    room: { custom_options: [{ kind: 'cinema' }] },
  });
  expect(decodeRoomSnapshot(snapshot(null), initialRoom.id)).toMatchObject({
    ok: false,
    issues: [{ path: ['custom_options', 0, 'kind'] }],
  });
});

it('rejects duplicate participants even when their count matches the room summary', () => {
  const member = { ...owner, status: 'ready' };
  const payload = JSON.stringify({
    ...initialRoom,
    participants: [member, member],
    participant_count: 2,
  });
  expect(decodeRoomSnapshot(payload, initialRoom.id)).toMatchObject({
    ok: false,
    issues: [{ code: 'custom', path: ['participants'] }],
  });
});

it('decodes battle data only for a room in the battle phase', () => {
  const decode = (status: Room['status'], round: Battle | null) =>
    decodeRoomSnapshot(JSON.stringify({ ...initialRoom, status, battle: round }), initialRoom.id);
  expect(decode('battle', battle)).toMatchObject({ ok: true, room: { status: 'battle' } });
  expect(decode('battle', null)).toMatchObject({ ok: false });
  expect(decode('lobby', battle)).toMatchObject({ ok: false });
  expect(decode('battle', { ...battle, choice: 'unknown' })).toMatchObject({
    ok: false,
    issues: [{ code: 'custom', path: ['battle', 'choice'] }],
  });
  expect(decode('battle', { ...battle, choice: first.id })).toMatchObject({
    ok: true,
    room: { battle: { choice: first.id } },
  });
});

it('rejects a created game room which cannot be opened by its invite code', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ ...initialRoom, invite_code: 'ABC1234' }),
  );
  try {
    await expect(
      gameRooms.create({
        title: initialRoom.title,
        mode: initialRoom.mode,
        filters: initialRoom.filters,
      }),
    ).rejects.toBeInstanceOf(ApiContractError);
  } finally {
    vi.restoreAllMocks();
  }
});
