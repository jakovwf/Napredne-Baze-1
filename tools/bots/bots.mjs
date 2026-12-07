// botovi koji crtaju po platnu uživo (demo: online brojač, chat, replay, statistika).
//
// upotreba:  node tools/bots/bots.mjs --bots 20 --pattern flag --url http://localhost:8080 --duration 120
//            node tools/bots/bots.mjs --help
//
// svaki bot: registracija (ili nalog iz tools/bots/.accounts.json), prijava (kolačić sid),
// Socket.IO, heartbeat na 15 s, pa crta svoj deo uzorka preko pixel:place uz cooldown servera.
import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';
import {
  PATTERNS,
  decodePng,
  fillPercent,
  flagPattern,
  hexToRgb,
  imagePattern,
  mandelbrotPattern,
  nearestColor,
  noisePattern,
  parseArgs,
  splitWork,
  textPattern,
} from './patterns.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ACCOUNTS_FILE = join(HERE, '.accounts.json');
const PASSWORD = 'bot-password-123';
const HEARTBEAT_MS = 15_000;
const STATUS_MS = 5_000;
const CHAT_LINES = [
  'zdravo svima',
  'ja crtam svoj deo',
  'jos malo pa gotovo',
  'lepa boja',
  'ko je ovo nacrtao?',
  'pozdrav iz bota',
  'cooldown me usporava',
  'idemo dalje',
  'super izgleda',
  'NBP!',
];

const HELP = `Botovi za PixelBoard: crtaju uzorak po platnu uživo.

  node tools/bots/bots.mjs [opcije]

  --bots <n>         broj botova (podrazumevano 10)
  --pattern <ime>    ${PATTERNS.join(' | ')} (podrazumevano flag)
  --text <tekst>     tekst za --pattern text (podrazumevano "NBP"; slova A-Z, cifre, . ! ? -)
  --image <putanja>  PNG slika za --pattern image (8-bitni RGB/RGBA; JPG prvo konvertuj u PNG)
  --url <adresa>     adresa aplikacije (podrazumevano http://localhost:8080)
  --duration <s>     koliko sekundi rade; 0 = do Ctrl+C (podrazumevano 120)
  --chat <0|1>       povremene poruke u chat (podrazumevano 1)
  --help             ovo uputstvo

Nalozi se čuvaju u tools/bots/.accounts.json i koriste ponovo (registracija je ograničena
sa REGISTER_RATE_LIMIT po IP adresi na sat). Za brže crtanje smanji cooldown, vidi README.`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let opts;
try {
  opts = parseArgs(process.argv.slice(2), {
    bots: 10,
    pattern: 'flag',
    text: 'NBP',
    image: '',
    url: 'http://localhost:8080',
    duration: 120,
    chat: 1,
    help: false,
  });
} catch (err) {
  console.error(`${err.message}\n\n${HELP}`);
  process.exitCode = 1;
}

if (opts?.help) console.log(HELP);
else if (opts)
  await main(opts).catch((err) => {
    console.error(`greška: ${err.message}`);
    process.exitCode = 1;
  });

async function main(o) {
  if (!PATTERNS.includes(o.pattern))
    throw new Error(`nepoznat uzorak "${o.pattern}" (${PATTERNS.join(', ')})`);
  if (!Number.isInteger(o.bots) || o.bots < 1 || o.bots > 500)
    throw new Error('--bots mora biti 1–500');
  const url = o.url.replace(/\/$/, '');

  const config = await getJson(`${url}/api/canvas/config`);
  const { width, height, palette } = config;
  const paletteRgb = palette.map(hexToRgb);
  const target = await buildTarget(o, width, height, paletteRgb);
  const shares = splitWork(target, o.bots);
  console.log(
    `platno ${width}×${height}, cooldown ${config.cooldownMs} ms, uzorak ${o.pattern}: ` +
      `${shares.reduce((a, s) => a + s.length, 0)} piksela na ${o.bots} botova`,
  );

  const state = {
    stopping: false,
    width,
    canvas: await fetchCanvas(url),
    sent: 0,
    ok: 0,
    chat: 0,
    errors: {},
    sockets: [],
    timers: [],
    wake: new Set(), // sleep-ovi koje Ctrl+C prekida
  };
  const stop = () => {
    if (state.stopping) return;
    state.stopping = true;
    console.log('\ngašenje...');
    for (const w of state.wake) w();
  };
  process.once('SIGINT', stop);
  if (o.duration > 0) state.timers.push(setTimeout(stop, o.duration * 1000));

  /** sleep koji se prekida pri gašenju */
  const wait = (ms) =>
    new Promise((resolve) => {
      if (state.stopping) return resolve();
      const done = () => {
        clearTimeout(t);
        state.wake.delete(done);
        resolve();
      };
      const t = setTimeout(done, ms);
      state.wake.add(done);
    });

  const accounts = await prepareAccounts(url, o.bots);
  if (accounts.length === 0) throw new Error('nijedan bot nema nalog');

  // status i osvežavanje platna (za preskakanje gotovih piksela i procenat)
  state.timers.push(
    setInterval(async () => {
      try {
        state.canvas = await fetchCanvas(url);
      } catch {
        // platno se možda oporavlja; sledeći put
      }
      const errs =
        Object.entries(state.errors)
          .map(([k, v]) => `${k} ${v}`)
          .join(', ') || 'nema';
      console.log(
        `poslato ${state.sent}, uspešno ${state.ok}, greške: ${errs}, chat ${state.chat}, ` +
          `povezanih ${state.sockets.filter((s) => s.connected).length}/${accounts.length}, ` +
          `ispunjeno ${fillPercent(target, state.canvas).toFixed(1)}%`,
      );
    }, STATUS_MS),
  );

  await Promise.all(
    accounts.map((acc, i) =>
      runBot({ url, acc, share: shares[i], target, state, wait, chat: o.chat !== 0 }).catch(
        (err) => {
          console.error(`${acc.username}: ${err.message}`);
        },
      ),
    ),
  );

  for (const t of state.timers) {
    clearTimeout(t);
    clearInterval(t);
  }
  for (const s of state.sockets) s.close();
  process.removeListener('SIGINT', stop);
  console.log(
    `kraj: poslato ${state.sent}, uspešno ${state.ok}, ` +
      `ispunjeno ${fillPercent(target, state.canvas).toFixed(1)}%`,
  );
}

async function buildTarget(o, width, height, paletteRgb) {
  switch (o.pattern) {
    case 'flag':
      return flagPattern(width, height, paletteRgb);
    case 'noise':
      return noisePattern(width, height, paletteRgb.length);
    case 'text':
      return textPattern(width, height, o.text, nearestColor([0, 0, 0], paletteRgb));
    case 'mandelbrot': {
      const colors = [
        [0, 0, 0],
        [30, 92, 153],
        [0, 131, 199],
        [0, 211, 221],
        [148, 224, 68],
        [229, 217, 0],
        [255, 106, 0],
        [229, 0, 0],
      ];
      return mandelbrotPattern(
        width,
        height,
        colors.map((c) => nearestColor(c, paletteRgb)),
      );
    }
    case 'image': {
      if (!o.image) throw new Error('--pattern image traži --image <putanja do PNG-a>');
      const img = decodePng(await readFile(o.image));
      return imagePattern(width, height, img, paletteRgb);
    }
  }
}

/** nalozi iz .accounts.json, a koji fale se registruju (redom, da se ne troši više nego što treba) */
async function prepareAccounts(url, count) {
  let saved = [];
  try {
    saved = JSON.parse(await readFile(ACCOUNTS_FILE, 'utf8'));
  } catch {
    // fajl još ne postoji
  }
  const accounts = [];
  for (let n = 0; n < count; n++) {
    let acc = saved[n];
    let cookie = acc ? await login(url, acc) : null;
    if (!cookie) {
      // nema naloga, ili ga nema na ovom serveru (npr. posle brisanja baze): novi nalog
      acc = { username: `bot_${n}_${randomBytes(2).toString('hex')}`, password: PASSWORD };
      const res = await fetch(`${url}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(acc),
      });
      if (res.status === 429) {
        const body = await res.json().catch(() => ({}));
        const min = Math.ceil((body.retryInMs ?? 3_600_000) / 60_000);
        console.error(
          `\nregistracija je ograničena (REGISTER_RATE_LIMIT po IP adresi na sat), ponovo za ~${min} min.\n` +
            `rešenje za demo: u .env postavi REGISTER_RATE_LIMIT=1000 i restartuj api\n` +
            `  (docker compose up -d api), ili pokreni manje botova (--bots ${accounts.length || 1}).\n` +
            `nastavljam sa ${accounts.length} botova koji već imaju nalog.\n`,
        );
        break;
      }
      if (!res.ok) throw new Error(`registracija ${acc.username}: HTTP ${res.status}`);
      saved[n] = acc;
      await writeFile(ACCOUNTS_FILE, JSON.stringify(saved, null, 2));
      cookie = await login(url, acc);
      if (!cookie) throw new Error(`prijava ${acc.username} nije uspela`);
    }
    accounts.push({ ...acc, cookie });
  }
  return accounts;
}

/** prijava; vraća "sid=..." ili null ako nalog ne postoji / lozinka ne važi */
async function login(url, acc) {
  const res = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: acc.username, password: acc.password }),
  });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`prijava ${acc.username}: HTTP ${res.status}`);
  const sid = res.headers.getSetCookie().find((c) => c.startsWith('sid='));
  return sid ? sid.split(';')[0] : null;
}

async function runBot({ url, acc, share, target, state, wait, chat }) {
  const socket = io(url, {
    transports: ['websocket'],
    extraHeaders: { cookie: acc.cookie },
  });
  state.sockets.push(socket);
  const heartbeat = () => socket.emit('presence:heartbeat');
  socket.on('connect', heartbeat);
  state.timers.push(setInterval(heartbeat, HEARTBEAT_MS));

  if (chat) {
    const say = () => {
      if (state.stopping) return;
      const text = CHAT_LINES[Math.floor(Math.random() * CHAT_LINES.length)];
      socket
        .timeout(5000)
        .emitWithAck('chat:send', { text })
        .then(
          (ack) => {
            if (ack.ok) state.chat++;
          },
          () => {},
        );
      state.timers.push(setTimeout(say, 30_000 + Math.random() * 30_000));
    };
    state.timers.push(setTimeout(say, 5_000 + Math.random() * 30_000));
  }

  const count = (code) => {
    state.errors[code] = (state.errors[code] ?? 0) + 1;
  };

  // prolazi kroz svoj deo dok ima piksela koji nisu u ciljnoj boji (i one koje su drugi prebojili)
  while (!state.stopping) {
    let todo = 0;
    for (const idx of share) {
      if (state.stopping) break;
      if (state.canvas[idx] === target[idx]) continue;
      todo++;
      const x = idx % state.width;
      const y = Math.floor(idx / state.width);
      for (;;) {
        if (state.stopping) break;
        let ack;
        try {
          state.sent++;
          ack = await socket
            .timeout(10_000)
            .emitWithAck('pixel:place', { x, y, color: target[idx] });
        } catch {
          count('TIMEOUT'); // nema veze ili odgovora: kratka pauza pa isti piksel
          await wait(1000);
          continue;
        }
        if (ack.ok) {
          state.ok++;
          state.canvas[idx] = target[idx];
          await wait(ack.cooldownMs); // tačno koliko server kaže
          break;
        }
        count(ack.error);
        if (ack.error === 'COOLDOWN') {
          await wait(ack.retryInMs ?? 1000);
          continue;
        }
        if (ack.error === 'NOT_READY') {
          await wait(2000); // platno se oporavlja
          continue;
        }
        if (ack.error === 'UNAUTHORIZED') {
          throw new Error('sesija ne važi (UNAUTHORIZED), bot staje');
        }
        break; // ZONE_LOCKED i slično: preskoči piksel
      }
    }
    if (todo === 0) await wait(STATUS_MS); // sve gotovo: čeka da neko preboji
  }
}

async function getJson(u) {
  const res = await fetch(u).catch((err) => {
    throw new Error(
      `${u} nije dostupan (${err.cause?.code ?? err.message}); da li je aplikacija pokrenuta?`,
    );
  });
  if (!res.ok) throw new Error(`${u}: HTTP ${res.status}`);
  return res.json();
}

/** trenutno platno (bajt po pikselu); čeka dok traje oporavak (503) */
async function fetchCanvas(url) {
  for (let i = 0; i < 30; i++) {
    const res = await fetch(`${url}/api/canvas`);
    if (res.status === 503) {
      await sleep(2000);
      continue;
    }
    if (!res.ok) throw new Error(`GET /api/canvas: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
  throw new Error('platno se predugo oporavlja');
}
