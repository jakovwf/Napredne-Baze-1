import { Logger } from '@nestjs/common';
import type { RedisService } from '../redis/redis.service';
import { MarketGateway } from './market.gateway';

describe('MarketGateway.onUpdate', () => {
  const emit = jest.fn();
  let gateway: MarketGateway;

  beforeEach(() => {
    emit.mockClear();
    gateway = new MarketGateway({} as RedisService);
    // local.emit: svaka instanca šalje samo svojim klijentima
    gateway.server = { local: { emit } } as unknown as MarketGateway['server'];
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('purchased ide klijentima kao market:purchased, bez polja type', () => {
    gateway.onUpdate(
      JSON.stringify({
        type: 'purchased',
        x1: 1,
        y1: 2,
        x2: 3,
        y2: 2,
        ownerId: 'u1',
        ownerName: 'pera',
        expiresAt: 99,
      }),
    );
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('market:purchased', {
      x1: 1,
      y1: 2,
      x2: 3,
      y2: 2,
      ownerId: 'u1',
      ownerName: 'pera',
      expiresAt: 99,
    });
  });

  it('listed ide klijentima kao market:listed, a cena null znači skinut oglas', () => {
    gateway.onUpdate(
      JSON.stringify({
        type: 'listed',
        x1: 0,
        y1: 0,
        x2: 0,
        y2: 0,
        sellerId: 'u1',
        sellerName: 'pera',
        price: 40,
      }),
    );
    expect(emit).toHaveBeenCalledWith('market:listed', {
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 0,
      sellerId: 'u1',
      sellerName: 'pera',
      price: 40,
    });
  });

  it('neispravan JSON i nepoznat tip se ignorišu', () => {
    gateway.onUpdate('nije json');
    gateway.onUpdate(JSON.stringify({ type: 'nepoznato' }));
    expect(emit).not.toHaveBeenCalled();
  });
});
