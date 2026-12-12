import type { Filters, Mode } from './types';

export interface GameRoomDraft {
  title: string;
  mode: Mode;
  filters: Filters;
}

export type RoomCreation = { kind: 'standard'; title: string } | ({ kind: 'game' } & GameRoomDraft);

export interface CustomOption {
  title: string;
  description: string;
}

export function roomPath(namespace: string, id: string) {
  return namespace + '/' + encodeURIComponent(id);
}

export function optionsPath(namespace: string, id: string, optionId?: string) {
  return roomPath(namespace, id) + '/options' + (optionId ? '/' + encodeURIComponent(optionId) : '');
}
