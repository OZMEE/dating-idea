import { z } from 'zod';
import { utcDateTimeSchema } from './dates';
import { normalizeInviteToken, validInviteCode } from './invitations';

const modeSchema = z.enum(['cinema', 'places']);
const statusSchema = z.enum(['lobby', 'voting', 'battle', 'finished']);
const identifier = z.string().min(1);
export const inviteCodeSchema = z.string().transform(normalizeInviteToken).refine(validInviteCode);
const count = z.number().int().nonnegative();
export const httpsUrl = z.url({ protocol: /^https$/ });
// Браузер убирает табуляцию и переводы строк и может прочитать обратную косую черту как разделитель URL.
const localImagePath = z.string().regex(/^\/(?![\\/])[^\\\t\r\n]*$/);
const imageUrl = z.union([httpsUrl, localImagePath]);

export const profileSchema = z
  .object({
    id: identifier,
    name: z.string().optional(),
    username: identifier,
    avatar: imageUrl.nullish(),
  })
  .transform(({ id, name, username, avatar }) => ({
    id,
    name: name?.trim() || username,
    username,
    avatar: avatar ?? null,
  }));

export const sessionSchema = z.object({ token: identifier, user: profileSchema });

// В develop вход, регистрация и обновление сессии возвращают одну и ту же пару токенов.
const bearerToken = z.string().regex(/^[A-Za-z0-9._~+/-]+=*$/);
export const tokenPairSchema = z.object({
  access_token: bearerToken,
  refresh_token: bearerToken,
  token_type: z.literal('bearer').default('bearer'),
});

const participantSchema = z.object({
  id: identifier,
  name: z.string(),
  avatar: imageUrl.nullable(),
  status: z.enum(['waiting', 'ready', 'voting', 'choosing', 'finished']),
});

// Игровой API всегда указывает режим. У ручных вариантов стандартного API своя схема.
const gameCardSchema = z.object({
  id: identifier,
  kind: modeSchema,
  title: z.string(),
  description: z.string(),
  image: imageUrl.nullable(),
  tags: z.array(z.string()),
  meta: z.string(),
  rating: z.number().nullish(),
  year: z.number().nullish(),
  url: httpsUrl.nullish(),
  participant_owner_id: z.string().nullish(),
});

const filtersSchema = z.object({
  genre: z.string(),
  year_from: z.number().int(),
  year_to: z.number().int(),
  radius: z.number().positive(),
  cuisine: z.string(),
});

export const roomSummarySchema = z.object({
  id: identifier,
  title: z.string(),
  invite_code: inviteCodeSchema,
  mode: modeSchema,
  status: statusSchema,
  revision: count,
  created_at: utcDateTimeSchema,
  finished_at: utcDateTimeSchema.nullish().transform((value) => value ?? null),
  participant_count: count,
  winner: gameCardSchema.nullable(),
  reason: z
    .enum(['match', 'battle', 'score', 'empty'])
    .nullish()
    .transform((value) => value ?? null),
});

const gameRoomSchema = roomSummarySchema.extend({
  owner_id: identifier,
  participants: z
    .array(participantSchema)
    .refine(
      (participants) => new Set(participants.map(({ id }) => id)).size === participants.length,
      'Участники комнаты должны иметь уникальные ID.',
    ),
  filters: filtersSchema,
  custom_options: z.array(gameCardSchema),
  deck: z.array(gameCardSchema),
  total: count,
  done: count,
  superlike_used: z.boolean(),
});

export const roomSchema = z.discriminatedUnion('status', [
  gameRoomSchema.extend({
    status: z.literal('battle'),
    battle: z
      .object({
        round: z.number().int().positive(),
        pair: z
          .tuple([gameCardSchema, gameCardSchema])
          .refine(([left, right]) => left.id !== right.id, 'В паре должны быть разные карточки.'),
        ends_at: utcDateTimeSchema,
        choice: z.string().nullable(),
      })
      .refine(({ choice, pair }) => choice === null || pair.some(({ id }) => id === choice), {
        path: ['choice'],
      }),
  }),
  gameRoomSchema.extend({ status: statusSchema.exclude(['battle']), battle: z.null() }),
]);

export const wishSchema = z.object({
  card: gameCardSchema,
  watched: z.boolean(),
  created_at: utcDateTimeSchema,
});

const tasteSchema = z.object({ name: z.string(), count: z.number().int().positive() });
export const tastesSchema = z.object({ cinema: z.array(tasteSchema), places: z.array(tasteSchema) });
