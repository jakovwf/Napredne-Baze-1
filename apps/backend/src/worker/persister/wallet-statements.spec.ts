import { parseMove } from './move-record';
import { walletStatements } from './move-writer';

const limits = { width: 300, height: 300, colors: 32 };
const A = '0b0e5d28-3c0a-4f0f-8d63-0d6a3f3c9a11';
const B = '1c1f6e39-4d1b-4a1a-9e74-1e7b4a4d0b22';

const move = (id: string, uid: string, bal?: number) =>
  parseMove(
    id,
    [
      'uid',
      uid,
      'u',
      'x',
      'x',
      '1',
      'y',
      '2',
      'c',
      '3',
      ...(bal === undefined ? [] : ['bal', String(bal)]),
    ],
    limits,
  );

describe('walletStatements', () => {
  it('po korisniku jedan upis sa najnovijim stanjem i vremenom poteza u mikrosekundama', () => {
    const st = walletStatements([
      move('1000-1', A, 502),
      move('1000-0', A, 501), // stariji, iako stiže kasnije
      move('1001-0', B, 700),
    ]);
    expect(st).toHaveLength(2);
    expect(st[0].params.slice(0, 3)).toEqual(['main', A, 502]);
    expect(String(st[0].params[3])).toBe('1000001');
    expect(st[1].params.slice(0, 3)).toEqual(['main', B, 700]);
  });

  it('potez bez stanja (admin, stare poruke) ne piše ništa', () => {
    expect(move('1000-0', A).balance).toBeUndefined();
    expect(walletStatements([move('1000-0', A)])).toEqual([]);
  });
});
