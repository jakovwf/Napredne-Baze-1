import {
  InvalidEventError,
  monthKey,
  parseZoneEvent,
  zoneEventStatements,
} from './zone-event';

const zoneId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const base = [
  'zoneId',
  zoneId,
  'ownerId',
  ownerId,
  'ownerName',
  'pera',
  'x1',
  '1',
  'y1',
  '2',
  'x2',
  '3',
  'y2',
  '4',
  'lockedAt',
  String(Date.UTC(2026, 11, 31, 23, 59)),
  'expiresAt',
  String(Date.UTC(2027, 0, 1, 0, 4)),
];

describe('parseZoneEvent', () => {
  it('zaključavanje i oslobađanje', () => {
    const locked = parseZoneEvent(['type', 'zone_locked', ...base]);
    expect(locked).toMatchObject({
      type: 'zone_locked',
      zoneId,
      x2: 3,
      ownerName: 'pera',
    });
    expect(locked.releasedAt).toBeUndefined();

    const released = parseZoneEvent([
      'type',
      'zone_released',
      ...base,
      'releasedAt',
      '1000',
      'reason',
      'expired',
    ]);
    expect(released).toMatchObject({
      reason: 'expired',
      releasedAt: new Date(1000),
    });
  });

  it('neispravan događaj baca InvalidEventError', () => {
    expect(() => parseZoneEvent(['type', 'nesto', ...base])).toThrow(
      InvalidEventError,
    );
    expect(() =>
      parseZoneEvent(['type', 'zone_locked', ...base.slice(2)]),
    ).toThrow(InvalidEventError);
    expect(() =>
      parseZoneEvent([
        'type',
        'zone_released',
        ...base,
        'releasedAt',
        '1',
        'reason',
        'nepoznat',
      ]),
    ).toThrow(InvalidEventError);
  });

  it('prihvata razlog admin (admin je otključao tuđu zonu)', () => {
    const released = parseZoneEvent([
      'type',
      'zone_released',
      ...base,
      'releasedAt',
      '1000',
      'reason',
      'admin',
    ]);
    expect(released.reason).toBe('admin');
  });
});

describe('zoneEventStatements', () => {
  const locked = parseZoneEvent(['type', 'zone_locked', ...base]);

  it('mesec particije je mesec zaključavanja (UTC), ne isteka', () => {
    expect(monthKey(locked.lockedAt)).toBe('2026-12');
    const [byMonth] = zoneEventStatements(
      locked,
      '1-0',
      locked.lockedAt.getTime(),
    );
    expect(byMonth.params[0]).toBe('2026-12');
  });

  it('aktivna zona dobija TTL = preostalo vreme; istekla i oslobođena u batch-u se ne upisuju', () => {
    const at = locked.lockedAt.getTime();
    const all = zoneEventStatements(locked, '1-0', at);
    expect(all).toHaveLength(3);
    expect(all[2].query).toContain('USING TTL ?');
    expect(all[2].params.at(-1)).toBe(5 * 60);
    expect(
      zoneEventStatements(locked, '1-0', at + 4 * 60_000 + 1)[2].params.at(-1),
    ).toBe(60);
    expect(
      zoneEventStatements(locked, '1-0', locked.expiresAt.getTime()),
    ).toHaveLength(2);
    expect(zoneEventStatements(locked, '1-0', at, true)).toHaveLength(2);
  });

  it('oslobađanje: UPDATE oba istorijska reda i DELETE aktivne', () => {
    const released = parseZoneEvent([
      'type',
      'zone_released',
      ...base,
      'releasedAt',
      '5',
      'reason',
      'manual',
    ]);
    const st = zoneEventStatements(released, '1-0');
    expect(st.map((s) => s.query.split(' ')[0])).toEqual([
      'UPDATE',
      'UPDATE',
      'DELETE',
    ]);
    expect(st[0].params.slice(0, 3)).toEqual([
      new Date(5),
      'manual',
      '2026-12',
    ]);
  });
});
