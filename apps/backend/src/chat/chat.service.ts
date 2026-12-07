import { Injectable } from '@nestjs/common';
import {
  CHAT_MAX_LENGTH,
  CHAT_RATE_LIMIT,
  CHAT_RATE_WINDOW_MS,
  CHAT_RECENT_COUNT,
  type ChatMessagePayload,
  type ChatSendError,
  type PublicUser,
} from '@pixelboard/shared';
import { RedisKeys } from '../redis/keys';
import { LuaScriptsService } from '../redis/lua-scripts.service';
import { RedisService } from '../redis/redis.service';

/** približna gornja granica dužine stream-a (MAXLEN ~) */
export const CHAT_STREAM_MAXLEN = 500;

export type ChatSendResult =
  | { ok: true; message: ChatMessagePayload }
  | { ok: false; error: ChatSendError; retryInMs?: number };

/** trim i provera dužine; null ako tekst nije ispravan */
export function normalizeChatText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text.length < 1 || text.length > CHAT_MAX_LENGTH) return null;
  return text;
}

/** jedna poruka iz stream-a ([id, [polje, vrednost, ...]]) u payload; null ako fali polje */
export function parseChatEntry(
  id: string,
  fields: string[],
): ChatMessagePayload | null {
  const map = new Map<string, string>();
  for (let i = 0; i + 1 < fields.length; i += 2)
    map.set(fields[i], fields[i + 1]);
  const uid = map.get('userId');
  const username = map.get('username');
  const text = map.get('text');
  const ts = Number(map.get('ts'));
  if (!uid || !username || text === undefined || !Number.isFinite(ts)) {
    return null;
  }
  return { id, uid, username, text, ts };
}

/** live chat u Redis Stream-u chat:global */
@Injectable()
export class ChatService {
  constructor(
    private readonly redis: RedisService,
    private readonly lua: LuaScriptsService,
  ) {}

  /** validacija, pa rate limit, pa upis u stream */
  async send(
    user: PublicUser,
    rawText: unknown,
    now = Date.now(),
  ): Promise<ChatSendResult> {
    const text = normalizeChatText(rawText);
    if (text === null) return { ok: false, error: 'INVALID' };

    // atomično: brojač poruka u prozoru (INCR + PEXPIRE)
    const [allowed, retryInMs] = (await this.lua.run(
      'rate_limit',
      [RedisKeys.rlChat(user.id)],
      [CHAT_RATE_LIMIT, CHAT_RATE_WINDOW_MS],
    )) as [number, number];
    if (allowed !== 1) {
      return { ok: false, error: 'RATE_LIMITED', retryInMs: Number(retryInMs) };
    }

    // nova poruka; MAXLEN ~ čuva približno poslednjih 500
    const id = await this.redis.client.xadd(
      RedisKeys.chatGlobal(),
      'MAXLEN',
      '~',
      CHAT_STREAM_MAXLEN,
      '*',
      'userId',
      user.id,
      'username',
      user.username,
      'text',
      text,
      'ts',
      now,
    );
    return {
      ok: true,
      message: {
        id: id!,
        uid: user.id,
        username: user.username,
        text,
        ts: now,
      },
    };
  }

  /** poslednjih `count` poruka, od najstarije ka najnovijoj */
  async recent(count = CHAT_RECENT_COUNT): Promise<ChatMessagePayload[]> {
    // od najnovije unazad, pa se niz okreće
    const entries = await this.redis.client.xrevrange(
      RedisKeys.chatGlobal(),
      '+',
      '-',
      'COUNT',
      count,
    );
    return entries
      .map(([id, fields]) => parseChatEntry(id, fields))
      .filter((m): m is ChatMessagePayload => m !== null)
      .reverse();
  }
}
