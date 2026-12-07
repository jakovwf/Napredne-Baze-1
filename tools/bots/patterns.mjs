// čiste funkcije za botove: uzorci (ciljna slika), font, PNG, najbliža boja palete, podela posla.
// ciljna slika je Int16Array dužine width*height: indeks boje palete ili -1 (piksel se ne dira)
import { inflateSync } from 'node:zlib';

export const PATTERNS = ['flag', 'noise', 'text', 'image', 'mandelbrot'];

/** "#RRGGBB" → [r, g, b] */
export function hexToRgb(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

/** indeks najbliže boje palete (kvadrat rastojanja u RGB, sa težinama za ljudsko oko) */
export function nearestColor(rgb, paletteRgb) {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < paletteRgb.length; i++) {
    const [r, g, b] = paletteRgb[i];
    const d = 2 * (rgb[0] - r) ** 2 + 4 * (rgb[1] - g) ** 2 + 3 * (rgb[2] - b) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** trobojka preko celog platna (vodoravne trake: crvena, plava, bela) */
export function flagPattern(width, height, paletteRgb) {
  const stripes = [
    [198, 54, 60],
    [12, 64, 118],
    [255, 255, 255],
  ].map((c) => nearestColor(c, paletteRgb));
  const out = new Int16Array(width * height);
  for (let y = 0; y < height; y++) {
    const c = stripes[Math.min(2, Math.floor((y * 3) / height))];
    out.fill(c, y * width, (y + 1) * width);
  }
  return out;
}

/** nasumični pikseli iz palete; `random` se može zameniti u testu */
export function noisePattern(width, height, paletteSize, random = Math.random) {
  const out = new Int16Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = Math.floor(random() * paletteSize);
  return out;
}

// 5×7 font: svaki znak je 7 redova po 5 bitova (najviši bit = levi piksel)
const FONT = {
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 17, 25, 21, 19, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 21, 10],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
  0: [14, 17, 19, 21, 25, 17, 14],
  1: [4, 12, 4, 4, 4, 4, 14],
  2: [14, 17, 1, 2, 4, 8, 31],
  3: [31, 2, 4, 2, 1, 17, 14],
  4: [2, 6, 10, 18, 31, 2, 2],
  5: [31, 16, 30, 1, 1, 17, 14],
  6: [6, 8, 16, 30, 17, 17, 14],
  7: [31, 1, 2, 4, 8, 8, 8],
  8: [14, 17, 17, 14, 17, 17, 14],
  9: [14, 17, 17, 15, 1, 2, 12],
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '!': [4, 4, 4, 4, 4, 0, 4],
  '.': [0, 0, 0, 0, 0, 0, 4],
  '-': [0, 0, 0, 31, 0, 0, 0],
  '?': [14, 17, 1, 2, 4, 0, 4],
};

/** da li je piksel (col, row) znaka uključen; nepoznat znak je '?' */
export function glyphPixel(ch, col, row) {
  const rows = FONT[ch.toUpperCase()] ?? FONT['?'];
  return ((rows[row] >> (4 - col)) & 1) === 1;
}

/** tekst 5×7 fontom, uvećan koliko staje i centriran; ostali pikseli su -1 */
export function textPattern(width, height, text, color) {
  const out = new Int16Array(width * height).fill(-1);
  const chars = [...(text || ' ')];
  // znak je 5 kolona + 1 razmak; poslednji razmak se ne računa
  const cols = chars.length * 6 - 1;
  const scale = Math.max(1, Math.floor(Math.min(width / cols, height / 7)));
  const x0 = Math.floor((width - cols * scale) / 2);
  const y0 = Math.floor((height - 7 * scale) / 2);
  chars.forEach((ch, i) => {
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 5; col++) {
        if (!glyphPixel(ch, col, row)) continue;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const x = x0 + (i * 6 + col) * scale + dx;
            const y = y0 + row * scale + dy;
            if (x >= 0 && y >= 0 && x < width && y < height) out[y * width + x] = color;
          }
        }
      }
    }
  });
  return out;
}

/** Mandelbrotov skup: broj iteracija do bekstva mapiran na boje iz `colors` */
export function mandelbrotPattern(width, height, colors, maxIter = 40) {
  const out = new Int16Array(width * height);
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const cr = -2.2 + (px / width) * 3.2;
      const ci = -1.2 + (py / height) * 2.4;
      let [zr, zi, i] = [0, 0, 0];
      while (i < maxIter && zr * zr + zi * zi <= 4) {
        [zr, zi] = [zr * zr - zi * zi + cr, 2 * zr * zi + ci];
        i++;
      }
      out[py * width + px] = i === maxIter ? colors[0] : colors[1 + (i % (colors.length - 1))];
    }
  }
  return out;
}

/**
 * minimalan PNG dekoder (node:zlib, bez biblioteke): 8 bita po kanalu, bez interlace-a,
 * tipovi boja 0 (siva), 2 (RGB), 3 (paleta), 4 (siva + alfa) i 6 (RGBA). vraća RGBA.
 */
export function decodePng(buf) {
  const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
  if (buf.length < 8 || SIG.some((b, i) => buf[i] !== b)) {
    throw new Error('nije PNG (podržan je samo PNG; JPG prvo konvertuj u PNG)');
  }
  let pos = 8;
  let width = 0,
    height = 0,
    depth = 0,
    type = 0,
    interlace = 0;
  let plte = null,
    trns = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const name = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (name === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      [depth, type, , , interlace] = [data[8], data[9], data[10], data[11], data[12]];
    } else if (name === 'PLTE') plte = data;
    else if (name === 'tRNS') trns = data;
    else if (name === 'IDAT') idat.push(data);
    else if (name === 'IEND') break;
    pos += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (depth !== 8 || !channels || interlace !== 0) {
    throw new Error(
      `PNG nije podržan (dubina ${depth}, tip ${type}, interlace ${interlace}); sačuvaj kao 8-bitni RGB/RGBA bez interlace-a`,
    );
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const px = Buffer.alloc(stride * height);
  // filteri redova: 0 None, 1 Sub, 2 Up, 3 Average, 4 Paeth
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? px[y * stride + i - channels] : 0;
      const b = y > 0 ? px[(y - 1) * stride + i] : 0;
      const c = y > 0 && i >= channels ? px[(y - 1) * stride + i - channels] : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[y * stride + i] = (line[i] + pred) & 0xff;
    }
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = px.subarray(i * channels, (i + 1) * channels);
    let r,
      g,
      b,
      al = 255;
    if (type === 0) [r, g, b] = [s[0], s[0], s[0]];
    else if (type === 4) [r, g, b, al] = [s[0], s[0], s[0], s[1]];
    else if (type === 2) [r, g, b] = s;
    else if (type === 6) [r, g, b, al] = s;
    else {
      if (!plte) throw new Error('PNG sa paletom nema PLTE');
      [r, g, b] = plte.subarray(s[0] * 3, s[0] * 3 + 3);
      al = trns && s[0] < trns.length ? trns[s[0]] : 255;
    }
    rgba.set([r, g, b, al], i * 4);
  }
  return { width, height, rgba };
}

/**
 * slika smanjena na platno uz očuvan odnos stranica (centrirana), prosekom piksela koji padaju
 * u isti piksel platna, pa mapirana na najbližu boju palete; providni pikseli su -1
 */
export function imagePattern(width, height, img, paletteRgb) {
  const out = new Int16Array(width * height).fill(-1);
  const scale = Math.min(width / img.width, height / img.height, 1);
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const x0 = Math.floor((width - w) / 2);
  const y0 = Math.floor((height - h) / 2);
  for (let ty = 0; ty < h; ty++) {
    for (let tx = 0; tx < w; tx++) {
      const sx1 = Math.floor((tx * img.width) / w),
        sx2 = Math.max(sx1 + 1, Math.floor(((tx + 1) * img.width) / w));
      const sy1 = Math.floor((ty * img.height) / h),
        sy2 = Math.max(sy1 + 1, Math.floor(((ty + 1) * img.height) / h));
      let [r, g, b, a, n] = [0, 0, 0, 0, 0];
      for (let sy = sy1; sy < sy2; sy++) {
        for (let sx = sx1; sx < sx2; sx++) {
          const i = (sy * img.width + sx) * 4;
          r += img.rgba[i];
          g += img.rgba[i + 1];
          b += img.rgba[i + 2];
          a += img.rgba[i + 3];
          n++;
        }
      }
      if (a / n < 128) continue;
      out[(y0 + ty) * width + x0 + tx] = nearestColor([r / n, g / n, b / n], paletteRgb);
    }
  }
  return out;
}

/** round-robin podela: i-ti piksel uzorka (koji nije -1) ide botu i % bots */
export function splitWork(target, bots) {
  const shares = Array.from({ length: bots }, () => []);
  let k = 0;
  for (let i = 0; i < target.length; i++) {
    if (target[i] < 0) continue;
    shares[k % bots].push(i);
    k++;
  }
  return shares;
}

/** udeo ciljnih piksela koji već imaju ciljnu boju (0–100) */
export function fillPercent(target, canvas) {
  let total = 0,
    done = 0;
  for (let i = 0; i < target.length; i++) {
    if (target[i] < 0) continue;
    total++;
    if (canvas[i] === target[i]) done++;
  }
  return total === 0 ? 100 : (done / total) * 100;
}

/** argumenti komandne linije: --ime vrednost ili --zastavica */
export function parseArgs(argv, defaults) {
  const out = { ...defaults };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`nepoznat argument "${a}"`);
    const key = a.slice(2);
    if (!(key in defaults)) throw new Error(`nepoznata opcija --${key}`);
    if (typeof defaults[key] === 'boolean') out[key] = true;
    else {
      const v = argv[++i];
      if (v === undefined) throw new Error(`--${key} traži vrednost`);
      out[key] = typeof defaults[key] === 'number' ? Number(v) : v;
      if (typeof defaults[key] === 'number' && !Number.isFinite(out[key])) {
        throw new Error(`--${key} mora biti broj`);
      }
    }
  }
  return out;
}
