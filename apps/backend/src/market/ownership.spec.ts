import { pixelPrice, rectArea } from '@pixelboard/shared';
import { ownerField, ownerValue, parseOwnedPixel } from './ownership';

describe('pixelPrice', () => {
  it('10 + floor(sqrt(potezi)), primeri iz README-a', () => {
    expect(pixelPrice(0)).toBe(10);
    expect(pixelPrice(100)).toBe(20);
    expect(pixelPrice(2500)).toBe(60);
    expect(pixelPrice(10000)).toBe(110);
  });

  it('zaokružuje naniže i ne pada ispod osnovne cene', () => {
    expect(pixelPrice(99)).toBe(19); // sqrt(99) = 9.94
    expect(pixelPrice(101)).toBe(20);
    expect(pixelPrice(-5)).toBe(10);
  });
});

describe('rectArea', () => {
  it('granice su uključene', () => {
    expect(rectArea({ x1: 3, y1: 4, x2: 3, y2: 4 })).toBe(1);
    expect(rectArea({ x1: 0, y1: 0, x2: 9, y2: 9 })).toBe(100);
  });
});

describe('vlasništvo u hash-u pixels:owners', () => {
  const uid = '11111111-1111-4111-8111-111111111111';

  it('vrednost i polje se vraćaju u OwnedPixel', () => {
    const value = ownerValue(uid, 1_800_000_000_000, 'pera_1');
    expect(value).toBe(`${uid}|1800000000000|pera_1`);
    expect(parseOwnedPixel(ownerField(12, 7), value)).toEqual({
      x: 12,
      y: 7,
      ownerId: uid,
      ownerName: 'pera_1',
      expiresAt: 1_800_000_000_000,
    });
  });

  it('neispravno polje ili vrednost daju null', () => {
    expect(parseOwnedPixel('12-7', `${uid}|1|a`)).toBeNull();
    expect(parseOwnedPixel('1:2', 'bez-delimitera')).toBeNull();
    expect(parseOwnedPixel('1:2', `${uid}|nije-broj|a`)).toBeNull();
  });
});
