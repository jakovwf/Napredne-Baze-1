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
| Marketplace: krediti i heat | Hash `wallet:balances`, hash `heat:cells` (`HINCRBY` u istoj Lua skripti kao potez) | `redis/lua/place_pixel.lua`, `market/wallet.controller.ts` |
| Marketplace: kupovina piksela | Atomična Lua skripta (cena iz heat-a ili oglasa, krediti kupca i prodavaca, ograničenja); vlasništvo je hash `pixels:owners` sa istekom po polju (`HPEXPIREAT`, Redis 7.4) | `redis/lua/buy_pixels.lua`, `market/market.service.ts` |
| Marketplace: oglasi | ZSET `market:listings` (score = cena po pikselu), atomično postavljanje i skidanje oglasa Lua skriptom, uživo preko Pub/Sub `market:updates` | `redis/lua/list_pixels.lua`, `market/market.gateway.ts` |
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
| Marketplace | `wallets` (stanje kredita, `USING TIMESTAMP`), `credit_ledger_by_user` (istorija), `pixel_ownership_active` (`USING TTL`), `pixel_listings_active` (oglasi) | `worker/persister/market-event.ts`, `market/market-state.service.ts` |
| Registracija, jedinstveno korisničko ime | `users_by_username` sa LWT `INSERT ... IF NOT EXISTS` | `auth/users.service.ts` |
| Vraćanje platna posle pada Redisa | Najnoviji snapshot plus replay poteza iz `moves_by_time` posle `last_stream_id` | `canvas/recovery.service.ts` |

Šema svih tabela je u `infra/cassandra/schema.cql`.

## Marketplace piksela (sve faze urađene)

Korisnik virtuelnim kreditima (bez pravog novca) **privremeno** kupuje piksele, od sistema ili od drugog korisnika. Cena kod sistema zavisi od heatmape: što se u nekom delu platna više bojilo, to je skuplji.

### Pravila

**Krediti**

- Svaki korisnik počinje sa 500 kredita.
- Svaki uspešan potez donosi 1 kredit. Admin ne zarađuje, jer nema cooldown.

**Kupovina od sistema**

- Cena piksela je `10 + floor(sqrt(potezi))`, gde su `potezi` broj poteza u njegovoj heatmap ćeliji 10×10. Primeri: 0 poteza → 10, 100 → 20, 2500 → 60, 10000 → 110.
- Odjednom se kupuje jedan piksel ili pravougaonik do 100 piksela, sve ili ništa.
- Klijent uz kupovinu šalje najvišu cenu koju prihvata. Ako je cena u međuvremenu porasla preko nje, kupovina se odbija.
- Jedan korisnik može istovremeno da poseduje najviše 500 piksela.
- Ne može se kupiti piksel koji je već nečiji, ni pravougaonik koji dodiruje tuđu aktivnu zonu (inače bi se zona zaobišla). Admin ne kupuje, jer sme da boji bilo koji piksel.

**Vlasništvo**

- Traje 24 h (`MARKET_OWNERSHIP_MINUTES`, podrazumevano 1440; za demo npr. 2). Po isteku piksel je ponovo slobodan, a boja ostaje.
- Dok traje, samo vlasnik (i admin) može da boji piksel. Cooldown važi i za vlasnika.
- Kupljen piksel ima prednost nad zonom: vlasnik ga boji i kad je u tuđoj zoni, a vlasnik zone ne može da ga prefarba.

**Prodaja između korisnika**

- Vlasnik stavlja jedan ili više svojih piksela (pravougaonik do 100) na prodaju i sam bira cenu po pikselu (1–1000). Može da je promeni ili da skine oglas.
- Kupac ih kupuje istim dugmetom „Kupi piksele": u izboru mogu da budu slobodni pikseli (cena iz heat-a) i pikseli na prodaju (cena oglasa), kupovina je i dalje sve ili ništa. Pikseli koji nisu na prodaju blokiraju kupovinu, kao i svoji.
- Kupac plaća prodavcu, bez provizije, i dobija **ceo novi period** vlasništva. Prodavac više ne može da boji piksel.
- Oglas važi dok je autor vlasnik. Kupovina ga briše, a istekao piksel se više ne vidi na prodaji; ako ga neko kupi od sistema, zaostali oglas se briše.
- Admin ne prodaje, jer ne poseduje piksele.

### Redis

| Stavka | Kako |
|---|---|
| Stanje kredita | Hash `wallet:balances` (korisnik → krediti) |
| Heat po ćeliji | Hash `heat:cells`, `HINCRBY` u `place_pixel.lua` |
| Vlasnici piksela | Hash `pixels:owners`: polje `x:y`, vrednost `vlasnikId\|istekMs\|ime`; svako polje ističe samo (`HPEXPIREAT`, Redis 7.4), pa nema posla za scheduler |
| Pikseli korisnika | ZSET `pixels:user:{uid}` (score = istek), za ograničenje od 500 piksela |
| Oglasi | ZSET `market:listings` (score = cena po pikselu, član = `x:y`); prodavac je trenutni vlasnik piksela, pa se ne čuva posebno |
| Kupovina | `redis/lua/buy_pixels.lua`: cena, stanje, ograničenja, skidanje kredita i upis vlasništva u jednom koraku |
| Zaštita pri bojenju | `place_pixel.lua` čita `pixels:owners`: tuđ piksel vraća `PIXEL_OWNED`, vlasnika zona ne zaustavlja |
| Red ka Cassandri | Postojeći `stream:events` (događaji `pixels_purchased`, `pixels_sales`, `pixels_listed`) i `stream:moves` |
| Uživo | Pub/Sub `market:updates` (`purchased` i `listed`); `market/market.gateway.ts` šalje klijentima `market:purchased` i `market:listed` |

Atomičnost sprečava da dva korisnika kupe isti piksel ili da neko potroši više nego što ima. `buy_pixels.lua` u istom koraku prebacuje novac prodavcima, skida piksele sa njihovih spiskova i briše oglase za sve kupljene piksele (i prodate i zaostale). Skripta gradi ključ `pixels:user:{prodavac}` iz prefiksa, pa radi na jednoj Redis instanci, ali ne na Cluster-u.

### Cassandra

| Tabela | Ključ | Za šta |
|---|---|---|
| `credit_ledger_by_user` | `((user_id), created_at, tx_id)`, najnovije prvo | istorija kupovina i prodaja korisnika |
| `wallets` | `((scope), user_id)` | stanje kredita, za oporavak |
| `pixel_ownership_active` | `((scope), x, y)`, `USING TTL` | aktivna vlasništva, za oporavak |
| `pixel_listings_active` | `((scope), x, y)` | oglasi, za oporavak |

Posle gubitka Redisa vraćaju se krediti, vlasništva, oglasi i heat (iz `heatmap_total`) pre nego što platno ponovo primi poteze. Oglas iz Cassandre važi samo ako je njegov autor i dalje vlasnik i ako je mlađi od vlasništva (`listed_at >= purchased_at`); kupovina ne briše red, pa se zastareli redovi ignorišu, a prepisuju se sledećim oglasom na istom pikselu.

### Faze

1. **Urađeno.** Krediti i heat u Redisu, prikaz stanja korisniku (`GET /api/wallet`, toolbar). Upis stanja u `wallets`, a oporavak i prvo učitavanje radi `market/market-state.service.ts` (oznaka `market:loaded`). Podešava se sa `MARKET_START_CREDITS` (500) i `MARKET_EARN_PER_MOVE` (1).
2. **Urađeno.** Kupovina od sistema (backend):
   - `POST /api/market/buy` (telo `{x1, y1, x2, y2, maxTotal}`, odgovor 201 sa `{pixels, total, balance, expiresAt}`; greške 4xx sa poljem `code`: `TAKEN`, `PRICE_CHANGED`, `INSUFFICIENT_FUNDS`, `OWNED_LIMIT`, `ZONE_LOCKED`, `TOO_LARGE`, `INVALID_RECT`, `ADMIN`, `NOT_READY`),
   - `GET /api/market/quote?x1&y1&x2&y2` (cena unapred), `GET /api/market/owned` (svi kupljeni pikseli) i `GET /api/market/ledger` (moja istorija kredita),
   - worker iz `stream:events` upisuje istoriju, stanje kredita i vlasništvo (`worker/persister/market-event.ts`), a oporavak ih vraća iz Cassandre pre nego što platno primi poteze.
3. **Urađeno.** Prikaz na platnu:
   - dugme „Kupi piksele" u doku: prevlačenje po platnu bira pravougaonik (najviše 100 piksela), cena stiže sa servera (`GET /api/market/quote`, uz kratko čekanje dok prevlačenje ne zastane), a potvrda šalje `maxTotal` = prikazana cena (`market/market-panel`, `market/market.store.ts`),
   - kupljeni pikseli se crtaju preko platna na providnom `<canvas>` sloju (moji ljubičasto, tuđi žuto, `market/market-layer`), a prelazak mišem preko piksela pokazuje vlasnika i koliko mu još traje,
   - kupovina se javlja uživo: `buy_pixels.lua` radi `PUBLISH` na kanal `market:updates`, svaka api instanca ga šalje klijentima kao `market:purchased` (`market/market.gateway.ts`); klijent ponovo učitava `GET /api/market/owned` pri povezivanju i posle oporavka, a istek vlasništva uklanja sam (server ne šalje događaj za istek),
   - klijent ne dozvoljava bojenje tuđeg kupljenog piksela, a vlasnik sme da boji svoj piksel i u tuđoj zoni.
4. **Urađeno.** Prodaja između korisnika:
   - `POST /api/market/list` (`{x1, y1, x2, y2, price}`) i `POST /api/market/unlist` (pravougaonik), oba za prijavljene; greške `NOT_OWNER`, `INVALID_PRICE` i ostale kao pri kupovini; `GET /api/market/listings` (javno, od najjeftinijeg),
   - `GET /api/market/quote` i `POST /api/market/buy` sad razumeju oglase (`fromUsers` u odgovoru),
   - worker upisuje oglase (`pixels_listed`) i prodaje (`pixels_sales`: stavka `sale` u istoriji i novo stanje prodavca) u Cassandru, a oporavak vraća oglase,
   - na platnu: dugme „Prodaj piksele" (izbor svojih piksela i cena po pikselu, „Skini sa prodaje"), oglasi su zeleni, a hover pokazuje cenu; prodavcu se kredit osvežava kad mu neko kupi piksel,
   - stranica `/market` (`pages/market-page`): oglasi sa dugmetom „Kupi" za pojedinačan piksel i istorija mojih kredita (kupovine i prodaje).
5. **Urađeno.** Testovi i dopuna `docs/DEMO.md`: korak 7 (marketplace) i marketplace tabele u koraku 8. Unit testovi: `market/ownership.spec.ts`, `market/market.gateway.spec.ts`, `worker/persister/market-event.spec.ts`, `market/market-logic.spec.ts`, `market/market.store.spec.ts`, `market/market-panel/market-panel.spec.ts`; integracioni: `test/integration/market.int-spec.ts` (cena, atomičnost, konkurencija, istek, zone, oglasi, prodaja, oporavak, REST) i `gateway.int-spec.ts` (market:purchased kroz dve instance).

### Poznata ograničenja

- Heat se samo uvećava, pa cene kod sistema nikad ne padaju. Kasnije se može računati samo aktivnost iz poslednjih 24 h.
- Cena može namerno da se napumpa bojenjem; cooldown to samo usporava.
- Potezi i kupovine idu kroz dva različita stream-a. Ako Redis padne posle poteza koji je već upisan, a pre događaja kupovine koji je prethodio, stanje kredita je već umanjeno, a vlasništvo se ne vraća (nema ga u Cassandri). Prozor je reda veličine sekunde (lag workera).
- Izmene oglasa i prodaje prolaze kroz isti stream kao i ostalo, pa važi isti prozor od oko sekunde kao gore: oglas postavljen neposredno pre pada Redisa može da se izgubi, a prodavac se ponovo postavlja.
- Redovi u `pixel_listings_active` nemaju TTL: kupljen piksel zadržava zastareo red dok se ne prepiše (najviše jedan red po pikselu platna).
- Traži Redis 7.4 ili noviji (`HPEXPIREAT`); stariji ne zna tu komandu pa kupovina ne radi.
- Stanje kredita u Cassandri nosi vreme iz Redisa; ako se potez i kupovina dogode u istoj milisekundi, posle pada Redisa stanje može da odstupi za 1 kredit.
- Brojači u Cassandri su približni, pa posle oporavka cene mogu malo da odstupe.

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
