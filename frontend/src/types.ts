import type { z } from 'zod';
import type { roomSchema, roomSummarySchema } from './contracts';

export type Mode = 'cinema' | 'places';
export type Status = 'lobby' | 'voting' | 'battle' | 'finished';
export type Vote = 'pass' | 'like' | 'superlike' | 'veto';
export type Tab = 'home' | 'history' | 'wishlist' | 'profile';

export interface User {
  id: string;
  name: string;
  avatar: string | null;
}

export interface Profile extends User {
  username: string;
}

// Стандартная комната показывает ручные варианты без привязки к жанру или типу места.
export interface Card {
  id: string;
  kind: Mode | null;
  title: string;
  description: string;
  image: string | null;
  tags: string[];
  meta: string;
  rating?: number | null;
  year?: number | null;
  url?: string | null;
  participant_owner_id?: string | null;
}

export interface Filters {
  genre: string;
  year_from: number;
  year_to: number;
  radius: number;
  cuisine: string;
}

export interface RoomSummary {
  id: string;
  title: string;
  invite_code: string;
  mode: Mode | null;
  status: Status;
  created_at: string;
  finished_at: string | null;
  participant_count: number | null;
  winner?: Card | null;
  reason: 'match' | 'battle' | 'score' | 'empty' | null;
}

export type Room = z.infer<typeof roomSchema>;
export type GameRoomSummary = z.infer<typeof roomSummarySchema>;
export type Battle = Extract<Room, { status: 'battle' }>['battle'];

export interface Wish {
  card: Card;
  watched: boolean;
  created_at: string;
}

export type Tastes = Record<Mode, { name: string; count: number }[]>;
