# Demo scenario (odbrana, ~10 minuta)

Koraci redom pokazuju svaku prijavljenu stavku. Komande se pokreću iz korena repoa, a stack je podignut sa `docker compose up -d --build` (vidi README). Primeri su za bash; u PowerShell-u zameni `\` na kraju reda sa `` ` ``.

**Priprema (pre odbrane):**
- U `.env` postavi `REGISTER_RATE_LIMIT=1000`, da botovi mogu da se registruju, pa pokreni `docker compose up -d api`.
- Spusti cooldown za botove: `docker compose exec redis redis-cli HSET config:canvas cooldown_ms 200`. Za korak 2 ga vrati na `5000`, ili prvo uradi korak 2.
- Otvori dva prozora browsera na `http://localhost:8080`: jedan normalan, jedan privatni (inkognito).

## 1. Pokretanje i jedinstveno korisničko ime

```bash
docker compose ps                     # svi servisi Up, api (healthy); cassandra-init Exited (0)
curl -s http://localhost:8080/api/health
# {"status":"ok","redis":"up","cassandra":"up","canvas":"ready"}

curl -s -o /dev/null -w "%{http_code}\n" -X POST http://localhost:8080/api/auth/register \
  -H "Content-Type: application/json" -d '{"username":"demo_ana","password":"lozinka-123"}'
# 201
curl -s -X POST http://localhost:8080/api/auth/register \
  -H "Content-Type: application/json" -d '{"username":"DEMO_ANA","password":"lozinka-123"}'
# {"message":"Korisničko ime je zauzeto","error":"Conflict","statusCode":409}
```

Jedinstvenost bez obzira na velika i mala slova garantuje Cassandra LWT (`INSERT ... IF NOT EXISTS` u `users_by_username`). U UI-ju ista greška glasi „Korisničko ime je već zauzeto.“

## 2. Bojenje, cooldown, live prikaz

- U oba prozora se prijavi kao `demo_ana`. Klik na piksel ga boji odmah, a u drugom prozoru se ista promena vidi za manje od sekunde (Pub/Sub `canvas:updates` → Socket.IO).
- Odmah posle toga klikni u drugom prozoru (isti korisnik, prozor ne zna za cooldown). Server odbija potez greškom COOLDOWN, a UI kaže „Još malo strpljenja, sledeći piksel za N s.“ Cooldown je ključ `cooldown:{uid}` sa `PX` TTL-om, u istoj Lua skripti kao i upis (`place_pixel.lua`).

```bash
docker compose exec redis redis-cli --scan --pattern 'cooldown:*'   # ključ postoji dok cooldown traje
```

## 3. Botovi, online brojač, chat

```bash
docker compose exec redis redis-cli HSET config:canvas cooldown_ms 200
node tools/bots/bots.mjs --bots 20 --pattern flag --duration 180
# platno 300×300, cooldown 200 ms, uzorak flag: ... piksela na 20 botova
# poslato ..., uspešno ..., greške: ..., chat ..., povezanih 20/20, ispunjeno 12.3%
```

- Platno se popunjava trobojkom uživo.
- „Online“ u toolbar-u raste na 20 i više (ZSET `online:users`, heartbeat na 15 s).
- U chatu stižu poruke botova (Stream `chat:global`, rate limit Lua skriptom).

## 4. Zona

- U prvom prozoru klikni „Zaključaj zonu“, prevuci pravougaonik i izaberi 1 min, pa „Zaključaj“. Pojavi se okvir sa imenom i odbrojavanjem.
- U drugom (privatnom) prozoru se prijavi kao drugi korisnik i klikni u zonu. Poruka glasi „Ovaj deo platna je zaključao demo_ana, još m:ss.“ Botovi u zoni dobijaju ZONE_LOCKED.
- Posle minuta zona nestaje sama (scheduler u workeru, `unlock_zone.lua`).
- Admin (nalog iz `.env`) u doku ima dugme „Tuđe zone“ i može da otključa bilo koju pre isteka.
- Na `/zones` se vidi istorija iz Cassandre, sa „Učitaj još“ i „Samo moje“. Zona koju je otključao admin ima oznaku „otključao admin“.

```bash
docker compose exec redis redis-cli ZRANGE zones:active 0 -1 WITHSCORES
# id|x1|y1|x2|y2|ownerId  i istek u ms (dok zona traje)
```

## 5. Istorija piksela, replay, statistika

- **Istorija piksela:** desni klik (ili dug pritisak, ili dugme „Informacije“) na piksel otvara dijalog sa istorijom iz `pixel_history`, najnovije prvo.
- **`/replay`:** „Pusti“ i brzina ×100 ili ×1000. Crtež se odigrava od snapshot-a #0 (prazno platno), a klizačem se premotava.
- **`/stats`:** heatmap preko platna, potezi po satu (24 h / 7 dana) i potrošnja boja za dan (counter tabele).

## 6. Pad Redisa i oporavak iz Cassandre

Stanje pre (sačekaj da botovi završe, ili ih zaustavi sa Ctrl+C):

```bash
docker compose exec redis redis-cli XINFO GROUPS stream:moves   # pending 0, lag 0: sve je u Cassandri
node tools/demo/canvas-hash.mjs http://localhost:8080
# sha256   68dd3f58...
# version  3472
```

Samo zaustavljanje Redisa:

```bash
docker compose stop redis
curl -s http://localhost:8080/api/health   # HTTP 503, "status":"error","redis":"down"
docker compose start redis
node tools/demo/canvas-hash.mjs http://localhost:8080   # isti hash
```

Bojenje ne radi dok je Redis zaustavljen. Posle `start` Redis sam učita podatke iz AOF-a sa volume-a, pa oporavak iz Cassandre nije ni potreban.

Pravi gubitak podataka Redisa (briše se volume):

```bash
docker compose rm -sf redis
docker volume rm napredne-baze-1_redis_data     # ime: <folder projekta>_redis_data (docker volume ls)
docker compose up -d redis
docker compose logs -f api
# ... platno spremno (snapshot v... + N poteza iz replay-a)
node tools/demo/canvas-hash.mjs http://localhost:8080
# 503 (oporavak u toku), ponovo za 2000 ms...
# sha256   68dd3f58...   (isti kao pre)
```

Dok oporavak traje, UI prikazuje „Platno se vraća, sačekaj trenutak…“, a potezi se odbijaju. `RecoveryService` uzima najnoviji snapshot i primenjuje poteze iz `moves_by_time` posle `last_stream_id`. Sesije su bile u Redisu, pa se korisnici ponovo prijavljuju.

Worker za to vreme sam ponovo pravi consumer grupe i nastavlja da upisuje poteze u Cassandru:

```bash
docker compose logs --since 2m worker | grep consumer
# WARN [Persister] nema consumer grupe za stream:moves (Redis obrisan), pravim je ponovo
# WARN [EventsPersister] nema consumer grupe za stream:events (Redis obrisan), pravim je ponovo
docker compose exec redis redis-cli ZRANGE zones:active 0 -1   # zona iz koraka 4 je vraćena, ako još traje
```

`config:canvas` se posle gubitka pravi iz `COOLDOWN_MS` (5000 ms). Ako botovi treba ponovo da crtaju brzo, vrati cooldown:

```bash
docker compose exec redis redis-cli HSET config:canvas cooldown_ms 200
```

Botove koji su radili tokom gubitka pokreni ponovo: nalozi su u Cassandri, pa se prijave istim nalozima iz `tools/bots/.accounts.json`.

## 7. Pogled u baze

**Redis** (`docker compose exec redis redis-cli <komanda>`):

| Komanda | Očekivano |
|---|---|
| `STRLEN canvas:main` | `90000` (300×300, bajt po pikselu) |
| `GET canvas:version` | broj poteza do sada, npr. `3472` |
| `HGETALL config:canvas` | `width 300 height 300 cooldown_ms 200` |
| `XINFO GROUPS stream:moves` | `name persisters`, `pending 0`, `lag 0` (worker je stigao) |
| `ZRANGE zones:active 0 -1` | prazno, ili `id\|x1\|y1\|x2\|y2\|ownerId` dok zona traje |
| `ZCARD online:users` | broj korisnika sa heartbeat-om u poslednjih 45 s (npr. `20` dok botovi rade) |
| `XLEN chat:global` | broj poruka u chatu (najviše ~500) |

**Cassandra** (`docker compose exec cassandra cqlsh -e "<upit>"`; za `<dan>` i ostale parametre zameni današnji UTC datum):

| Upit | Očekivano |
|---|---|
| `SELECT username, role, created_at FROM pixelboard.users_by_username LIMIT 3;` | admin, demo_ana, botovi |
| `SELECT placed_at, username, color FROM pixelboard.pixel_history WHERE x = 0 AND y = 0 LIMIT 3;` | potezi na pikselu (0, 0), najnoviji prvi |
| `SELECT placed_at, x, y, color FROM pixelboard.moves_by_time WHERE bucket = '<YYYYMMDDHH>' LIMIT 3;` | potezi iz tog sata, rastuće po vremenu |
| `SELECT taken_at, canvas_version, last_stream_id FROM pixelboard.canvas_snapshots WHERE scope = 'main';` | najnoviji prvi; poslednji red je #0 (`0`, `0-0`) |
| `SELECT cell_x, cell_y, moves FROM pixelboard.heatmap_total WHERE grid = '10x10' LIMIT 3;` | brojači po ćelijama 10×10 |
| `SELECT hour, moves FROM pixelboard.activity_by_hour WHERE day = '<YYYY-MM-DD>';` | potezi po satu (UTC) |
| `SELECT color, uses FROM pixelboard.color_usage_daily WHERE day = '<YYYY-MM-DD>' LIMIT 5;` | upotreba boja za dan |
| `SELECT locked_at, owner_name, release_reason FROM pixelboard.zone_locks_by_month WHERE month = '<YYYY-MM>' LIMIT 3;` | zona iz koraka 4, `release_reason` je `expired` ili `manual` |
| `SELECT zone_id, owner_name, expires_at FROM pixelboard.zone_locks_active WHERE scope = 'main';` | aktivne zone (red sam nestaje po TTL-u) |
