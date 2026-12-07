import { isRealDay } from './stats.controller';
import { dayOf, daysBetween } from './stats.service';

describe('stats pomoćne funkcije', () => {
  it('dayOf je UTC dan', () => {
    expect(dayOf(Date.UTC(2026, 11, 31, 23, 59))).toBe('2026-12-31');
  });

  it('daysBetween obuhvata svaki dan koji opseg dodiruje', () => {
    const from = Date.UTC(2026, 11, 30, 22);
    expect(daysBetween(from, Date.UTC(2027, 0, 1, 1))).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
    ]);
    expect(daysBetween(from, from + 1000)).toEqual(['2026-12-30']);
  });

  it('isRealDay odbija nepostojeće datume', () => {
    expect(isRealDay('2024-02-29')).toBe(true);
    expect(isRealDay('2026-02-29')).toBe(false);
    expect(isRealDay('2026-13-01')).toBe(false);
  });
});
