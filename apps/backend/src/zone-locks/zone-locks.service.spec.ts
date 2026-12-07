import {
  decodeCursor,
  encodeCursor,
  monthOf,
  parseZoneHash,
  previousMonth,
  zoneMember,
} from './zone-locks.service';

describe('zone-locks pomoćne funkcije', () => {
  it('monthOf i previousMonth (UTC, preko granice godine)', () => {
    expect(monthOf(Date.UTC(2027, 0, 1, 0, 30))).toBe('2027-01');
    expect(previousMonth('2027-01')).toBe('2026-12');
    expect(previousMonth('2026-10')).toBe('2026-09');
  });

  it('zoneMember je format koji čita place_pixel.lua', () => {
    expect(
      zoneMember({ id: 'z', ownerId: 'u', x1: 1, y1: 2, x2: 3, y2: 4 }),
    ).toBe('z|1|2|3|4|u');
  });

  it('parseZoneHash: brojevi iz stringova, null kad fali polje', () => {
    const h = {
      id: 'z',
      ownerId: 'u',
      ownerName: 'pera',
      x1: '1',
      y1: '2',
      x2: '3',
      y2: '4',
      lockedAt: '10',
      expiresAt: '20',
      member: 'z|1|2|3|4|u',
    };
    expect(parseZoneHash(h)).toEqual({
      id: 'z',
      ownerId: 'u',
      ownerName: 'pera',
      x1: 1,
      y1: 2,
      x2: 3,
      y2: 4,
      lockedAt: 10,
      expiresAt: 20,
    });
    expect(parseZoneHash({})).toBeNull();
    expect(parseZoneHash({ ...h, expiresAt: 'x' })).toBeNull();
  });

  it('kursor: tam i nazad, a neispravan je null', () => {
    const c = { m: '2026-12', p: '00ab' };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(decodeCursor(encodeCursor({ p: 'ff' }))).toEqual({ p: 'ff' });
    expect(decodeCursor('nije-json')).toBeNull();
    expect(decodeCursor(encodeCursor({ m: '2026-1' }))).toBeNull();
    expect(decodeCursor(encodeCursor({ p: 'zz' }))).toBeNull();
  });
});
