# PixelBoard

Projekat iz predmeta Napredne baze podataka (Elfak), teme I (Cassandra) i II (Redis).

Zajednicko piksel platno u realnom vremenu. Korisnici boje piksele (jedan na svakih 5 sekundi), zakljucavaju zone i pisu u chat. Moze da se vidi istorija svakog piksela, replay crteza i statistika.

Tehnologije: Angular, NestJS, Socket.IO, Redis, Cassandra, Docker.

## Pokretanje

Potreban je Docker.

```
cp .env.example .env
docker compose up -d --build
```

Pre pokretanja u `.env` promeniti `ADMIN_PASSWORD`.

Aplikacija je na http://localhost:8080 (Cassandri treba oko minut da se podigne).

## Pokretanje za razvoj

Potrebni su Node 22 i Docker.

```
npm install
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d redis cassandra cassandra-init
cp .env.local.example apps/backend/.env.local
```

Zatim, svaka komanda u svom terminalu:

```
npm run start:api
npm run start:worker
npm run start:frontend
```

Aplikacija je na http://localhost:4200.

Testovi: `npm test`, a integracioni (traze pokrenute baze) `npm run test:integration -w backend`.

## Redis

- trenutno stanje platna (BITFIELD)
- provera i upis poteza, cooldown i zone (Lua skripte)
- sesije i online korisnici
- chat (Stream)
- slanje promena uzivo (Pub/Sub)
- red poteza i dogadjaja koji idu u Cassandru (Stream)
- krediti korisnika

## Cassandra

- korisnici (jedinstveno ime preko IF NOT EXISTS)
- istorija svih poteza i istorija svakog piksela
- replay i vracanje platna posle pada Redisa (snapshot + potezi)
- statistika (counter tabele)
- istorija zona
- stanje i istorija kredita

Sema je u `infra/cassandra/schema.cql`.

## Krediti i zone

Korisnik krece sa 500 kredita i dobija 1 po potezu. Zona kosta (povrsina / 10, zaokruzeno navise) x broj minuta i moze da se produzi. Admin ne placa i moze da otkljuca svaku zonu.
