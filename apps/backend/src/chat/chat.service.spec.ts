import { CHAT_MAX_LENGTH, type PublicUser } from '@pixelboard/shared';
import type { LuaScriptsService } from '../redis/lua-scripts.service';
import type { RedisService } from '../redis/redis.service';
import { ChatService, normalizeChatText, parseChatEntry } from './chat.service';

const user: PublicUser = { id: 'u1', username: 'pera', role: 'user' };

describe('normalizeChatText', () => {
  it('trim i granice 1–200', () => {
    expect(normalizeChatText('  zdravo  ')).toBe('zdravo');
    expect(normalizeChatText('a')).toBe('a');
    expect(normalizeChatText('x'.repeat(CHAT_MAX_LENGTH))).toHaveLength(
      CHAT_MAX_LENGTH,
    );
    expect(normalizeChatText('x'.repeat(CHAT_MAX_LENGTH + 1))).toBeNull();
    expect(normalizeChatText('   ')).toBeNull();
    expect(normalizeChatText('')).toBeNull();
    expect(normalizeChatText(42)).toBeNull();
    expect(normalizeChatText(undefined)).toBeNull();
  });
});

describe('parseChatEntry', () => {
  it('polja iz stream-a u payload', () => {
    expect(
      parseChatEntry('5-0', [
        'userId',
        'u1',
        'username',
        'pera',
        'text',
        'hej',
        'ts',
        '5',
      ]),
    ).toEqual({ id: '5-0', uid: 'u1', username: 'pera', text: 'hej', ts: 5 });
  });

  it('poruka bez obaveznog polja se preskače', () => {
    expect(parseChatEntry('5-0', ['userId', 'u1', 'text', 'hej'])).toBeNull();
  });
});

describe('ChatService', () => {
  const client = {
    xadd: jest.fn().mockResolvedValue('100-0'),
    xrevrange: jest.fn(),
  };
  const lua = { run: jest.fn() };
  const service = new ChatService(
    { client } as unknown as RedisService,
    lua as unknown as LuaScriptsService,
  );

  beforeEach(() => jest.clearAllMocks());

  it('nevalidan tekst ne troši rate limit i ne upisuje', async () => {
    expect(await service.send(user, '   ')).toEqual({
      ok: false,
      error: 'INVALID',
    });
    expect(lua.run).not.toHaveBeenCalled();
    expect(client.xadd).not.toHaveBeenCalled();
  });

  it('rate limit odbija bez upisa i vraća preostalo vreme', async () => {
    lua.run.mockResolvedValue([0, 7000]);
    expect(await service.send(user, 'hej')).toEqual({
      ok: false,
      error: 'RATE_LIMITED',
      retryInMs: 7000,
    });
    expect(client.xadd).not.toHaveBeenCalled();
  });

  it('dozvoljena poruka ide u chat:global sa MAXLEN ~', async () => {
    lua.run.mockResolvedValue([1, 0]);
    const res = await service.send(user, ' hej ', 100);
    expect(lua.run).toHaveBeenCalledWith(
      'rate_limit',
      ['rl:chat:u1'],
      [5, 10_000],
    );
    expect(client.xadd).toHaveBeenCalledWith(
      'chat:global',
      'MAXLEN',
      '~',
      500,
      '*',
      'userId',
      'u1',
      'username',
      'pera',
      'text',
      'hej',
      'ts',
      100,
    );
    expect(res).toEqual({
      ok: true,
      message: {
        id: '100-0',
        uid: 'u1',
        username: 'pera',
        text: 'hej',
        ts: 100,
      },
    });
  });

  it('recent okreće XREVRANGE u hronološki redosled', async () => {
    client.xrevrange.mockResolvedValue([
      ['2-0', ['userId', 'u1', 'username', 'a', 'text', 'drugi', 'ts', '2']],
      ['1-0', ['userId', 'u1', 'username', 'a', 'text', 'prvi', 'ts', '1']],
    ]);
    const res = await service.recent(2);
    expect(client.xrevrange).toHaveBeenCalledWith(
      'chat:global',
      '+',
      '-',
      'COUNT',
      2,
    );
    expect(res.map((m) => m.text)).toEqual(['prvi', 'drugi']);
  });
});
