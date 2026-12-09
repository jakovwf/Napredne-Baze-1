import { randomUUID } from 'node:crypto';
import type { LuaScriptsService } from '../../src/redis/lua-scripts.service';
import type { Redis } from 'ioredis';

/** FLUSHDB samo nad test bazom, nikad nad db 0 gde je razvojno platno */
export async function flushTestDb(client: Redis): Promise<void> {
  const db = client.options.db ?? 0;
  if (db === 0) {
    throw new Error(
      'Odbijam FLUSHDB nad Redis db 0, integracioni testovi koriste db različit od 0',
    );
  }
  // briše sve ključeve u test bazi
  await client.flushdb();
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** priprema prazno platno spremno za poteze (dimenzije iz okruženja) */
export async function seedCanvas(client: Redis): Promise<void> {
  const width = Number(process.env.CANVAS_WIDTH);
  const height = Number(process.env.CANVAS_HEIGHT);
  const cooldownMs = Number(process.env.COOLDOWN_MS);
  await client
    .multi()
    // platno: 1 bajt po pikselu, sve bele (0)
    .set('canvas:main', Buffer.alloc(width * height))
    .set('canvas:version', 0)
    .hset('config:canvas', {
      width,
      height,
      cooldown_ms: cooldownMs,
    })
    .set('canvas:status', 'ready')
    // da periodični oporavak ne učitava kredite i heat iz Cassandre usred testa
    .set('market:loaded', '1')
    .exec();
}

/** potez admina (bez cooldown-a) kroz place_pixel.lua; vraća odgovor skripte */
export function placeViaLua(
  lua: LuaScriptsService,
  x: number,
  y: number,
  color: number,
): Promise<(string | number)[]> {
  const uid = randomUUID();
  return lua.run(
    'place_pixel',
    [
      'canvas:main',
      'canvas:status',
      `cooldown:${uid}`,
      'zones:active',
      'stream:moves',
      'canvas:version',
      'config:canvas',
      'canvas:updates',
      'wallet:balances',
      'heat:cells',
      'pixels:owners',
    ],
    [uid, 'tester', x, y, color, Date.now(), 'admin', 500, 1, 10],
  ) as Promise<(string | number)[]>;
}
