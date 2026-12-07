// unit testovi za čiste funkcije botova (node:test, bez dodatnih biblioteka)
//   node --test tools/bots/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import {
  decodePng,
  fillPercent,
  flagPattern,
  glyphPixel,
  hexToRgb,
  imagePattern,
  nearestColor,
  noisePattern,
  parseArgs,
  splitWork,
  textPattern,
} from './patterns.mjs';

const PALETTE = ['#FFFFFF', '#000000', '#E50000', '#0000EA', '#02BE01'].map(hexToRgb);

/** mali PNG: svaki red ima svoj filter (bajtovi reda su već "filtrirani" po tom filteru) */
function png(width, height, type, rows, plte) {
  const chunk = (name, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(name, 'ascii'), data, Buffer.alloc(4)]); // CRC se ne proverava
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, type, 0, 0, 0], 8);
  const raw = Buffer.concat(rows.map(([filter, bytes]) => Buffer.from([filter, ...bytes])));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    ...(plte ? [chunk('PLTE', Buffer.from(plte))] : []),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('nearestColor bira najbližu boju palete', () => {
  assert.equal(nearestColor([250, 250, 250], PALETTE), 0);
  assert.equal(nearestColor([200, 20, 20], PALETTE), 2);
  assert.equal(nearestColor([10, 10, 10], PALETTE), 1);
});

test('flag: tri vodoravne trake preko celog platna', () => {
  const t = flagPattern(4, 6, PALETTE);
  assert.deepEqual([t[0], t[2 * 4], t[4 * 4], t[5 * 4 + 3]], [2, 3, 0, 0]);
  assert.ok(t.every((c) => c >= 0));
});

test('noise: sve boje iz palete', () => {
  let i = 0;
  const t = noisePattern(3, 2, 5, () => [0, 0.99, 0.5, 0.2, 0.4, 0.7][i++]);
  assert.deepEqual([...t], [0, 4, 2, 1, 2, 3]);
});

test('text: 5×7 font, centriran, ostalo -1', () => {
  assert.equal(glyphPixel('T', 0, 0), true);
  assert.equal(glyphPixel('T', 0, 1), false);
  assert.equal(glyphPixel('t', 2, 6), true); // mala slova kao velika
  const t = textPattern(7, 9, 'I', 1); // 5×7 u 7×9: pomak (1, 1)
  assert.equal(t[1 * 7 + 1 + 1], 1); // gornja crta slova I (kolona 1)
  assert.equal(t[0], -1);
  assert.equal([...t].filter((c) => c === 1).length, 11);
});

test('splitWork: round-robin bez -1, svaki piksel tačno jednom', () => {
  const target = Int16Array.from([5, -1, 5, 5, -1, 5, 5]);
  const shares = splitWork(target, 2);
  assert.deepEqual(shares, [
    [0, 3, 6],
    [2, 5],
  ]);
});

test('fillPercent: udeo ciljnih piksela koji su gotovi', () => {
  const target = Int16Array.from([1, -1, 2, 3]);
  assert.equal(fillPercent(target, Uint8Array.from([1, 9, 0, 3])), (2 / 3) * 100);
  assert.equal(fillPercent(Int16Array.from([-1]), Uint8Array.from([0])), 100);
});

test('decodePng: RGB sa filterima None, Sub, Up, Average i Paeth', () => {
  // isti piksel (10, 20, 30) u svakom redu, zapisan različitim filterima
  const buf = png(2, 5, 2, [
    [0, [10, 20, 30, 10, 20, 30]],
    [1, [10, 20, 30, 0, 0, 0]], // Sub: drugi piksel = prvi + 0
    [2, [0, 0, 0, 0, 0, 0]], // Up: isto kao red iznad
    [3, [5, 10, 15, 0, 0, 0]], // Average: (levo + gore) / 2
    [4, [0, 0, 0, 0, 0, 0]], // Paeth
  ]);
  const img = decodePng(buf);
  assert.equal(img.width, 2);
  assert.equal(img.height, 5);
  for (let i = 0; i < 10; i++) {
    assert.deepEqual([...img.rgba.subarray(i * 4, i * 4 + 4)], [10, 20, 30, 255], `piksel ${i}`);
  }
});

test('decodePng: paleta i odbijanje ne-PNG fajla', () => {
  const img = decodePng(png(2, 1, 3, [[0, [1, 0]]], [0, 0, 0, 229, 0, 0]));
  assert.deepEqual([...img.rgba], [229, 0, 0, 255, 0, 0, 0, 255]);
  assert.throws(() => decodePng(Buffer.from('\xff\xd8 jpeg')), /nije PNG/);
});

test('imagePattern: smanjuje uz očuvan odnos stranica, providno je -1', () => {
  // 4×2 slika: leva polovina crvena, desna providna → platno 2×2: gornji red ostaje -1
  const rgba = Buffer.alloc(4 * 2 * 4);
  for (let y = 0; y < 2; y++) {
    for (let x = 0; x < 4; x++) {
      rgba.set(x < 2 ? [229, 0, 0, 255] : [0, 0, 0, 0], (y * 4 + x) * 4);
    }
  }
  const t = imagePattern(2, 2, { width: 4, height: 2, rgba }, PALETTE);
  // smanjeno na 2×1 i centrirano vertikalno (red 0)
  assert.deepEqual([...t], [2, -1, -1, -1]);
});

test('parseArgs: podrazumevane vrednosti, brojevi i greške', () => {
  const d = { bots: 10, pattern: 'flag', help: false };
  assert.deepEqual(parseArgs(['--bots', '3', '--help'], d), {
    bots: 3,
    pattern: 'flag',
    help: true,
  });
  assert.throws(() => parseArgs(['--bots', 'x'], d), /broj/);
  assert.throws(() => parseArgs(['--nesto', '1'], d), /nepoznata/);
});
