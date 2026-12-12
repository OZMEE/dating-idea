import { expect, it, vi } from 'vitest';
import { ApiError, setAccessToken } from '../src/api';
import { standardOptionSaver, standardRooms } from '../src/standardRooms';
import type { Card } from '../src/types';

const draft = { title: 'Пицца', description: 'На ужин' };
const existing: Card = { ...draft, id: 'existing', kind: null, image: null, tags: [], meta: '' };
const added = { ...existing, id: 'added' };

it('scopes an unconfirmed option to the session that submitted it', async () => {
  const id = 'shared-room';
  const saved = { ...added, room_id: id };
  const read = vi.spyOn(standardRooms, 'options').mockResolvedValue([]);
  const write = vi
    .spyOn(standardRooms, 'addOption')
    .mockRejectedValueOnce(new Error('Ответ потерян.'))
    .mockResolvedValue(saved);
  try {
    setAccessToken('previous-member');
    await expect(standardOptionSaver.save(id, draft)).rejects.toMatchObject({ observation: 'missing' });
    expect(standardOptionSaver.needsVerification(id, draft)).toBe(true);
    setAccessToken('other-member');
    expect(standardOptionSaver.needsVerification(id, draft)).toBe(false);
    await expect(standardOptionSaver.save(id, draft)).resolves.toBe(saved);
    expect(write).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledOnce();
  } finally {
    setAccessToken('');
    vi.restoreAllMocks();
  }
});

it('sends the first option write even if the option list is unavailable', async () => {
  const read = vi.spyOn(standardRooms, 'options').mockRejectedValue(new ApiError(503, 'Сбой чтения.'));
  const saved = { ...added, room_id: 'saved' };
  const write = vi.spyOn(standardRooms, 'addOption').mockResolvedValue(saved);
  try {
    await expect(standardOptionSaver.save('saved', draft)).resolves.toBe(saved);
    expect(read).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledExactlyOnceWith('saved', draft);
  } finally {
    vi.restoreAllMocks();
  }
});

it('does not send another write while its previous outcome cannot be checked', async () => {
  const offline = new ApiError(503, 'Сервис временно недоступен.');
  vi.spyOn(standardRooms, 'options')
    .mockRejectedValueOnce(offline)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([added]);
  const write = vi.spyOn(standardRooms, 'addOption').mockRejectedValue(new Error('Связь потеряна.'));
  try {
    await expect(standardOptionSaver.save('verify', draft)).rejects.toMatchObject({
      observation: 'unavailable',
    });
    expect(standardOptionSaver.needsVerification('verify', draft)).toBe(true);
    await expect(standardOptionSaver.save('verify', draft)).rejects.toMatchObject({
      observation: 'missing',
    });
    await expect(standardOptionSaver.save('verify', draft)).rejects.toMatchObject({
      observation: 'found',
    });
    expect(write).toHaveBeenCalledOnce();
  } finally {
    vi.restoreAllMocks();
  }
});

it('lets the user submit again after the server definitively rejected the write', async () => {
  const read = vi.spyOn(standardRooms, 'options').mockResolvedValue([existing]);
  const saved = { ...added, room_id: 'retry' };
  const write = vi
    .spyOn(standardRooms, 'addOption')
    .mockRejectedValueOnce(new ApiError(422, 'Проверьте данные.'))
    .mockResolvedValueOnce(saved);
  try {
    await expect(standardOptionSaver.save('retry', draft)).rejects.toMatchObject({ status: 422 });
    expect(standardOptionSaver.needsVerification('retry', draft)).toBe(false);
    await expect(standardOptionSaver.save('retry', draft)).resolves.toBe(saved);
    expect(write).toHaveBeenCalledTimes(2);
    expect(read).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});

it('can start a separate option write explicitly after an unconfirmed response', async () => {
  const saved = { ...added, room_id: 'separate' };
  vi.spyOn(standardRooms, 'options').mockResolvedValue([]);
  const write = vi
    .spyOn(standardRooms, 'addOption')
    .mockRejectedValueOnce(new Error('Связь потеряна.'))
    .mockResolvedValueOnce(saved);
  try {
    await expect(standardOptionSaver.save('separate', draft)).rejects.toMatchObject({
      observation: 'missing',
    });
    await expect(standardOptionSaver.save('separate', draft)).rejects.toMatchObject({
      observation: 'missing',
    });
    expect(write).toHaveBeenCalledOnce();
    await expect(standardOptionSaver.save('separate', draft, { startNew: true })).resolves.toBe(saved);
    expect(write).toHaveBeenCalledTimes(2);
    expect(standardOptionSaver.needsVerification('separate', draft)).toBe(false);
  } finally {
    vi.restoreAllMocks();
  }
});
