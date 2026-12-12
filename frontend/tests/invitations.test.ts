import { describe, expect, it } from 'vitest';
import { inviteCodeSchema } from '../src/contracts';
import {
  normalizeInviteCode,
  normalizeInviteInput,
  readRoomInvite,
  roomLocation,
  validInviteCode,
} from '../src/invitations';

describe('room invitations', () => {
  it('accepts both the existing game code and the standard API code', () => {
    expect(validInviteCode(normalizeInviteCode('abc 234'))).toBe(true);
    expect(validInviteCode(normalizeInviteCode('abc 23456'))).toBe(true);
    expect(validInviteCode('ABC2345')).toBe(false);
    expect(readRoomInvite(new URL('https://app.example/?room=abc23456'))).toBe('ABC23456');
  });

  it('preserves VK parameters and unrelated hash values while updating a room link', () => {
    const url = new URL('https://app.example/?sign=signed&room=ABC234#room=QWE234&view=room');
    const updated = roomLocation(url, 'ABC23456');
    expect(updated.search).toBe('?sign=signed');
    expect(readRoomInvite(updated)).toBe('ABC23456');
    expect(roomLocation(updated).hash).toBe('#view=room');
    expect(url.searchParams.get('room')).toBe('ABC234');
  });

  it.each(['', 'abc2345'])('uses a valid query invite when the fragment code is %j', (hash) => {
    const url = new URL('https://app.example/?room=abc23456#room=' + hash + '&view=room');
    expect(readRoomInvite(url)).toBe('ABC23456');
    expect(normalizeInviteInput(url.href)).toBe('ABC23456');
  });

  it('prefers the fragment code when both invitation codes are valid', () => {
    const url = new URL('https://app.example/?room=abc23456#room=qwe234');
    expect(readRoomInvite(url)).toBe('QWE234');
  });

  it.each(['ß1234', 'ſ12345'])('rejects a non-ASCII invitation code everywhere (%s)', (code) => {
    const invalid = encodeURIComponent(code);
    expect(validInviteCode(normalizeInviteInput(code))).toBe(false);
    expect(normalizeInviteInput('https://vk.com/app321098#room=' + invalid)).toBe('');
    expect(readRoomInvite(new URL('https://app.example/?room=abc234#room=' + invalid))).toBe('ABC234');
    expect(inviteCodeSchema.safeParse(code).success).toBe(false);
  });

  it.each([
    ['https://vk.com/app321098#room=abc23456', 'ABC23456'],
    ['https://app.example/?room=abc234', 'ABC234'],
    ['https://vk.com/app321098#room=invalid', ''],
    ['https://vk.com/app321098', ''],
    ['ABC234567', 'ABC234567'],
    [' abc 234 ', 'ABC234'],
  ])('keeps pasted invitation input %s separate from its URL', (input, expected) => {
    expect(normalizeInviteInput(input)).toBe(expected);
  });

  it.each(['abc234', ' ABC23456 ', 'ABC1234', 'ABC#34'])(
    'parses API and link codes consistently (%s)',
    (code) => {
      const linkCode = readRoomInvite(new URL('https://app.example/#room=' + encodeURIComponent(code)));
      expect(inviteCodeSchema.safeParse(code).data ?? '').toBe(linkCode);
    },
  );
});
