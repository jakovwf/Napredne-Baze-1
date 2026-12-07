# PixelBoard

Globalno piksel platno u realnom vremenu, u stilu r/place: registrovani korisnici boje zajedničko platno uz cooldown između poteza, mogu da zaključaju zonu na nekoliko minuta i da pišu u chat uživo. Svaki potez ostaje zapisan, pa se vidi istorija svakog piksela, crtež može da se odigra kroz vreme (replay), a statistika pokazuje heatmap, aktivnost po satu i potrošnju boja. Redis je izvor istine za sadašnjost (atomične Lua skripte, TTL, Pub/Sub, Streams), a Cassandra za prošlost (istorija, brojači, snapshot-ovi), pa se platno vraća i posle gubitka Redisa.

Projekat iz predmeta Napredne baze podataka (Elfak), teme I (Cassandra) i II (Redis). Stack: Angular, NestJS, Socket.IO, Redis, Cassandra, Docker Compose.

```
  browser ──HTTP / WebSocket──► nginx (frontend, :FRONTEND_PORT)
                                  │  /api/*, /socket.io/*
                                  ▼
                           api (NestJS + Socket.IO) ◄──► Redis
                                  │ čitanje istorije,      ▲  platno, cooldown, zone, sesije,
                                  │ replay, statistike     │  online, chat, Pub/Sub, Streams
                                  ▼                        │
                              Cassandra ◄──── worker ──────┘
                                           (Redis Streams → Cassandra,
                                            snapshot-ovi, istek zona)
```

- `frontend`: Angular aplikacija iza nginx-a, koji prosleđuje `/api` i `/socket.io` ka `api`. Jedini servis sa portom na hostu.
- `api`: REST i Socket.IO (`APP_ROLE=api`). Potez se upisuje atomično u Redis, a promene idu svim klijentima preko Pub/Sub-a i Socket.IO Redis adaptera.
- `worker`: isti kod sa `APP_ROLE=worker`. Prebacuje Redis Stream-ove u Cassandru, pravi snapshot-ove platna i oslobađa istekle zone.
- `cassandra-init`: jednokratno primenjuje `infra/cassandra/schema.cql`, pa izlazi.

## Brzo pokretanje (produkcija)

Preduslov je Docker sa Docker Compose (npr. čista Linux VM sa ~4 GB RAM-a). Potreban je samo `.env`:

```bash
cp .env.example .env      # obavezno promeni ADMIN_PASSWORD
docker compose up -d --build
```

Aplikacija je na `http://<host>:8080`. Cassandra se diže oko minut, a `api` i `worker` je čekaju. Redis i Cassandra nemaju portove van Docker mreže, a svi servisi imaju `restart: unless-stopped`. Sa `NODE_ENV=production` backend odbija da se pokrene dok je `ADMIN_PASSWORD=change-me`.

Najvažnije promenljive u `.env` (ostale su opisane u `.env.example`):

| Ime | Podrazumevano | Opis |
|---|---|---|
| `NODE_ENV` | `production` | U produkciji se pri startu odbija `ADMIN_PASSWORD=change-me`. |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | `admin`, `change-me` | Prvi admin, upisuje se pri startu api-ja. Lozinku obavezno promeni. |
| `FRONTEND_PORT` | `8080` | Port na hostu na kom sluša nginx. |
| `COOKIE_SECURE` | `false` | `true` iza HTTPS-a (Cloudflare/Tailscale tunel ili reverse proxy). Preko običnog HTTP-a prijava sa `true` ne radi. |
| `ALLOWED_ORIGINS` | prazno | Dozvoljeni origin-i, odvojeni zarezom (npr. `https://board.example.com`). Prazno znači bez provere, što je dovoljno kad sve ide preko istog nginx-a. Ako je zadato, socket sa drugog origin-a se odbija. |
| `TRUST_PROXY` | `1` | Broj proxy-ja ispred api-ja čiji se `X-Forwarded-For` uzima za IP klijenta: `1` je samo nginx, `2` je tunel ispred nginx-a, `0` je bez proxy-ja. Vidi „IP klijenta iza proxy-ja“. |
| `CANVAS_WIDTH`, `CANVAS_HEIGHT` | `300`, `300` | Zadaju se pre prvog pokretanja; kasnija promena traži reset baza. |
| `COOLDOWN_MS` | `5000` | Pauza između dva poteza istog korisnika. |
| `REGISTER_RATE_LIMIT` | `5` | Registracija po IP adresi na sat. |
| `ZONE_MAX_AREA`, `ZONE_MAX_PER_USER`, `ZONE_MAX_ACTIVE` | `2500`, `1`, `20` | Ograničenja zona. |
| `SNAPSHOT_KEEP` | `12` | Koliko poslednjih snapshot-ova se čuva (uz snapshot #0, početak replay-a). |
| `CASSANDRA_MAX_HEAP_SIZE`, `CASSANDRA_HEAP_NEWSIZE` | `1G`, `256M` | Heap Cassandre; postavljaju se zajedno. |

### IP klijenta iza proxy-ja

Limit registracije (`REGISTER_RATE_LIMIT`) broji po IP adresi iz `req.ip`. nginx na `/api` i `/socket.io` dodaje adresu koju vidi na kraj zaglavlja `X-Forwarded-For` (`$proxy_add_x_forwarded_for`), pa lanac prethodnog proxy-ja ostaje sačuvan. Express sa `trust proxy = TRUST_PROXY` uzima `TRUST_PROXY`-tu adresu zdesna. Ono što klijent sam upiše levo od toga ne utiče na limit.

| Postavka | `TRUST_PROXY` | Šta je `req.ip` |
|---|---|---|
| `docker compose` (browser → nginx → api) | `1` | adresa koju vidi nginx. Na Linux-u je to adresa klijenta; na Docker Desktop-u (Windows/Mac) je gateway Docker mreže, jer objavljen port ide kroz Docker proxy. |
| Cloudflare Tunnel (ili drugi proxy) → nginx → api | `2` | adresa klijenta koju je dodao tunel. Port nginx-a tada mora biti dostupan samo tunelu, npr. `FRONTEND_PORT=127.0.0.1:8080`; inače bi neko ko pristupa nginx-u direktno mogao da podmetne adresu. |
| Razvoj bez nginx-a (`npm run start:api`) | `0` (u `.env.local.example`) | adresa TCP konekcije; `X-Forwarded-For` se ignoriše, pa se limit ne može zaobići lažnim zaglavljem |

Port 3000 api-ja nije objavljen van Docker mreže, pa u `docker compose` režimu do api-ja stiže samo nginx.

## Razvoj

Preduslovi su Node 22 ili noviji i Docker. Baze se dižu preko dev override-a, koji ih izlaže samo na `127.0.0.1`:

```bash
npm install
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d redis cassandra cassandra-init
```

Backend i frontend se zatim pokreću van Docker-a. Backend čita `apps/backend/.env.local` (`NODE_ENV=development`, baze na `localhost`):

```bash
cp .env.local.example apps/backend/.env.local
npm run start:api        # u drugom terminalu: npm run start:worker
npm run start:frontend   # http://localhost:4200, proxy ka api-ju na :3000
```

Provera: `GET http://localhost:3000/api/health` vraća 200 dok su Redis i Cassandra dostupni.

### Testovi

```bash
npm run lint
npm run build
npm test                               # unit: backend (jest), frontend (vitest), botovi (node:test)
npm run test:integration -w backend    # integracioni: traže baze iz dev override-a
npm run test:bots                      # samo čiste funkcije botova
```

Integracioni testovi rade nad Redis DB 1 i posebnim keyspace-om `pixelboard_test`, koji se pravi iznova pri svakom pokretanju. Razvojni podaci (DB 0, keyspace `pixelboard`) ostaju netaknuti.

## Šta radi Redis, šta Cassandra

Redosled prati prijavu tema. Putanje su relativne u odnosu na `apps/backend/src/`.

**Redis (tema II)**

| Stavka | Kako | Gde u kodu |
|---|---|---|
| Trenutno stanje platna | String `canvas:main` (1 bajt po pikselu), `canvas:version`, `config:canvas` | `redis/keys.ts`, `canvas/canvas.service.ts` |
| Validacija i upis poteza | Atomična Lua skripta: status, granice, cooldown, zona, `BITFIELD SET u8`, `INCR` verzije, `XADD`, `PUBLISH` | `redis/lua/place_pixel.lua` |
| Cooldown između poteza | Ključ `cooldown:{uid}` sa `SET ... PX` u istoj Lua skripti; preostalo vreme iz `PTTL` | `redis/lua/place_pixel.lua` |
| Zaključavanje zona | Lua skripte nad ZSET-om `zones:active` (score = istek) i hash-om `zone:{id}`; istek prati scheduler u workeru pod lock-om | `redis/lua/lock_zone.lua`, `redis/lua/unlock_zone.lua`, `worker/zone-scheduler.service.ts` |
| Sesije i online status | Hash `session:{sid}` sa TTL-om (sliding); ZSET `online:users` (score = poslednji heartbeat) | `auth/session.service.ts`, `presence/presence.service.ts` |
| Live prikaz promena | Pub/Sub `canvas:updates` i `zones:updates`, batch na 50 ms, Socket.IO Redis adapter za više instanci | `canvas/canvas.gateway.ts`, `zones/zones.gateway.ts` |
| Live chat | Stream `chat:global` (`MAXLEN ~ 500`), rate limit Lua skriptom (`rl:chat:{uid}`) | `chat/chat.service.ts`, `redis/lua/rate_limit.lua` |
| Red događaja ka trajnom skladištu | Stream-ovi `stream:moves` i `stream:events`, consumer grupa `persisters` (`XREADGROUP`, `XACK`, `XAUTOCLAIM`, `XTRIM MINID`) | `worker/persister/stream-persister.ts` |
| Registracija (zaštita) | Rate limit po IP adresi (`rl:register:{ip}`) | `auth/auth.controller.ts` |
| Oporavak posle pada Redisa | Redis prima stanje vraćeno iz Cassandre; lock `lock:recovery`, status `canvas:status` | `canvas/recovery.service.ts` |

**Cassandra (tema I)**

| Stavka | Kako | Gde u kodu |
|---|---|---|
| Trenutno stanje platna (trajno) | `canvas_snapshots`: jedna particija, `taken_at DESC`; čuva se #0 i poslednjih `SNAPSHOT_KEEP` | `snapshot/snapshots.service.ts`, `worker/snapshotter.service.ts` |
| Zaključavanje zona (istorija) | `zone_locks_by_month`, `zone_locks_by_owner`, `zone_locks_active` (`USING TTL`) | `worker/persister/zone-event.ts`, `zone-locks/zone-locks.service.ts` |
| Red događaja (odredište) | Idempotentan upis: ključ je izveden iz ID-a poruke u stream-u | `worker/persister/move-writer.ts`, `worker/persister/events-persister.service.ts` |
| Istorija poteza po pikselu | `pixel_history`: particija `(x, y)`, najnovije prvo, paging | `history/pixels.controller.ts` |
| Replay kroz vreme | `moves_by_time`: satni bucket-i, tuple relacija `(placed_at, seq) > (?, ?)`, plus snapshot kao početna slika | `snapshot/moves-reader.service.ts`, `replay/replay.service.ts` |
| Statistika i heatmap | Counter tabele `heatmap_total` (ćelije 10×10), `activity_by_hour`, `color_usage_daily` | `worker/persister/move-writer.ts`, `stats/stats.service.ts` |
| Registracija, jedinstveno korisničko ime | `users_by_username` sa LWT `INSERT ... IF NOT EXISTS` | `auth/users.service.ts` |
| Vraćanje platna posle pada Redisa | Najnoviji snapshot plus replay poteza iz `moves_by_time` posle `last_stream_id` | `canvas/recovery.service.ts` |

Šema svih tabela je u `infra/cassandra/schema.cql`.

## Struktura repoa

```
apps/backend/        NestJS (api i worker), Lua skripte u src/redis/lua, testovi u test/
apps/frontend/       Angular aplikacija i nginx.conf
packages/shared/     zajednički tipovi, paleta, konstante
infra/               schema.cql (Cassandra), redis.conf
tools/demo/          canvas-hash.mjs (hash platna pre i posle pada Redisa)
tools/bots/          botovi za demo
docs/DEMO.md         scenario odbrane (10 minuta)
```

## Botovi i demo skripta

Scenario odbrane, korak po korak sa komandama, je u [docs/DEMO.md](docs/DEMO.md).

`tools/bots/bots.mjs` pokreće botove koji crtaju uzorak po platnu uživo, pa se vide online brojač, chat, replay i statistika. Potrebna je samo pokrenuta aplikacija; `socket.io-client` je već u workspace-u.

```bash
node tools/bots/bots.mjs --help
node tools/bots/bots.mjs --bots 20 --pattern flag --url http://localhost:8080 --duration 120
node tools/bots/bots.mjs --pattern text --text "NBP"
node tools/bots/bots.mjs --pattern image --image slika.png   # samo PNG (8-bit RGB/RGBA)
```

Uzorci su `flag`, `noise`, `text`, `image` i `mandelbrot`. Pikseli uzorka se dele među botovima (round-robin). Svaki bot čeka tačno onoliko koliko server kaže (`cooldownMs`, odnosno `retryInMs` uz grešku COOLDOWN). Ctrl+C uredno gasi botove.

- **Cooldown za demo.** Vrednost se čita iz Redisa (`config:canvas`), a iz `COOLDOWN_MS` se upisuje samo pri oporavku platna. Najlakše je promeniti je odmah, bez restarta: `docker compose exec redis redis-cli HSET config:canvas cooldown_ms 200`. Za 300×300 i 20 botova sa 5000 ms crtanje bi trajalo satima.
- **Ograničenje registracije.** Dozvoljeno je `REGISTER_RATE_LIMIT` registracija po IP adresi na sat (podrazumevano 5). Za demo u `.env` postavi `REGISTER_RATE_LIMIT=1000` i pokreni `docker compose up -d api`. Nalozi botova se čuvaju u `tools/bots/.accounts.json` (u `.gitignore`), pa ponovno pokretanje ne troši registracije.

`tools/demo/canvas-hash.mjs [URL]` ispisuje SHA-256 i verziju platna. Pokreće se pre i posle gubitka Redisa: isti hash znači da je platno vraćeno iz Cassandre bez gubitka (vidi korak 6 u `docs/DEMO.md`).
