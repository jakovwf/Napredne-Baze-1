-- pixelboard: cassandra šema (idempotentno, može se primeniti više puta)
-- princip: jedna tabela po upitu, bez allow filtering-a

CREATE KEYSPACE IF NOT EXISTS pixelboard
  WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1};

USE pixelboard;

-- q1: registracija sa jedinstvenim username-om (insert ... if not exists), login po username-u
CREATE TABLE IF NOT EXISTS users_by_username (
  username_lower text PRIMARY KEY,
  user_id        uuid,
  username       text,        -- originalno pisanje za prikaz
  password_hash  text,        -- argon2id
  role           text,        -- 'user' | 'admin'
  created_at     timestamp
);

-- q2: istorija jednog piksela (ko, kada, kojom bojom), najnovije prvo
CREATE TABLE IF NOT EXISTS pixel_history (
  x         smallint,
  y         smallint,
  placed_at timestamp,
  seq       int,
  user_id   uuid,
  username  text,
  color     tinyint,
  PRIMARY KEY ((x, y), placed_at, seq)
) WITH CLUSTERING ORDER BY (placed_at DESC, seq DESC);

-- q3: svi potezi hronološki, po satnim bucket-ima (replay i oporavak)
CREATE TABLE IF NOT EXISTS moves_by_time (
  bucket    text,             -- 'YYYYMMDDHH' (utc)
  placed_at timestamp,
  seq       int,
  x         smallint,
  y         smallint,
  color     tinyint,
  user_id   uuid,
  PRIMARY KEY ((bucket), placed_at, seq)
) WITH CLUSTERING ORDER BY (placed_at ASC, seq ASC);

-- q4: heatmap (ćelije 10x10 → mreža 30x30)
CREATE TABLE IF NOT EXISTS heatmap_total (
  grid   text,                -- '10x10'
  cell_x smallint,
  cell_y smallint,
  moves  counter,
  PRIMARY KEY ((grid), cell_x, cell_y)
);

-- q5: aktivnost po satu u danu
CREATE TABLE IF NOT EXISTS activity_by_hour (
  day   date,
  hour  tinyint,
  moves counter,
  PRIMARY KEY ((day), hour)
);

-- q6: upotreba boja po danu
CREATE TABLE IF NOT EXISTS color_usage_daily (
  day   date,
  color tinyint,
  uses  counter,
  PRIMARY KEY ((day), color)
);

-- q7: istorija svih zona po mesecu zaključavanja, najnovije prvo
-- red se upisuje pri zaključavanju, a released_at i release_reason pri oslobađanju (UPDATE);
-- isti (month, locked_at, zone_id) je isti red, pa je ponovljen upis iz streama bezbedan
CREATE TABLE IF NOT EXISTS zone_locks_by_month (
  month          text,        -- 'YYYY-MM' (utc, po locked_at)
  locked_at      timestamp,
  zone_id        uuid,
  owner_id       uuid,
  owner_name     text,
  x1 smallint, y1 smallint, x2 smallint, y2 smallint,
  expires_at     timestamp,
  released_at    timestamp,   -- null dok zona traje
  release_reason text,        -- 'manual' | 'expired' | 'admin'
  PRIMARY KEY ((month), locked_at, zone_id)
) WITH CLUSTERING ORDER BY (locked_at DESC, zone_id ASC);

-- q8: istorija zona jednog korisnika ("moje zone"), najnovije prvo
CREATE TABLE IF NOT EXISTS zone_locks_by_owner (
  owner_id       uuid,
  locked_at      timestamp,
  zone_id        uuid,
  owner_name     text,
  x1 smallint, y1 smallint, x2 smallint, y2 smallint,
  expires_at     timestamp,
  released_at    timestamp,
  release_reason text,
  PRIMARY KEY ((owner_id), locked_at, zone_id)
) WITH CLUSTERING ORDER BY (locked_at DESC, zone_id ASC);

-- q8b: trenutno aktivne zone, za obnovu Redisa posle pada.
-- red se upisuje sa USING TTL (preostalo trajanje zone), pa nestaje sam pri isteku;
-- pri ručnom otključavanju se briše (DELETE)
CREATE TABLE IF NOT EXISTS zone_locks_active (
  scope      text,            -- 'main'
  zone_id    uuid,
  owner_id   uuid,
  owner_name text,
  x1 smallint, y1 smallint, x2 smallint, y2 smallint,
  locked_at  timestamp,
  expires_at timestamp,
  PRIMARY KEY ((scope), zone_id)
);

-- q10: stanje kredita svih korisnika, za obnovu Redisa posle pada (jedna particija).
-- red se upisuje USING TIMESTAMP iz vremena događaja, pa ponovljena ili zakasnela isporuka
-- iz streama ne može da pregazi novije stanje
CREATE TABLE IF NOT EXISTS wallets (
  scope   text,               -- 'main'
  user_id uuid,
  balance int,
  PRIMARY KEY ((scope), user_id)
);

-- q11: istorija transakcija kredita jednog korisnika, najnovije prvo.
-- red nosi tx_id iz Redisa, pa je ponovljen upis iz streama isti red (idempotentno).
-- zarada od poteza (+1) se ne beleži: izvedena je iz poteza
CREATE TABLE IF NOT EXISTS credit_ledger_by_user (
  user_id       uuid,
  created_at    timestamp,
  tx_id         uuid,
  kind          text,         -- 'purchase' (kupovina od sistema)
  amount        int,          -- promena kredita, negativno za trošak
  balance_after int,
  details       text,         -- npr. '10,10,12,12 (9 piksela)'
  PRIMARY KEY ((user_id), created_at, tx_id)
) WITH CLUSTERING ORDER BY (created_at DESC, tx_id ASC);

-- q12: kupljeni pikseli koji još traju, za obnovu Redisa posle pada (jedna particija).
-- red se upisuje sa USING TTL (preostalo trajanje vlasništva), pa nestaje sam pri isteku
CREATE TABLE IF NOT EXISTS pixel_ownership_active (
  scope        text,          -- 'main'
  x            smallint,
  y            smallint,
  owner_id     uuid,
  owner_name   text,
  purchased_at timestamp,
  expires_at   timestamp,
  PRIMARY KEY ((scope), x, y)
);

-- q9: snapshot-ovi platna (oporavak i početna tačka replay-a)
-- najnoviji pre trenutka t: where scope = 'main' and taken_at <= ? limit 1
CREATE TABLE IF NOT EXISTS canvas_snapshots (
  scope          text,        -- 'main'
  taken_at       timestamp,
  snapshot_id    uuid,
  canvas_version bigint,
  last_stream_id text,
  width          smallint,
  height         smallint,
  data           blob,        -- celo platno, 1 bajt po pikselu (90 KB za 300x300)
  PRIMARY KEY ((scope), taken_at)
) WITH CLUSTERING ORDER BY (taken_at DESC);

-- q13: piksel na prodaju (jedna particija). upisuje ga worker iz događaja oglasa, a skidanje
-- ga briše. kupovina piksela ga ne briše: pri oporavku važi samo oglas čiji je autor i dalje
-- vlasnik i koji je mlađi od vlasništva (listed_at >= purchased_at), ostali redovi se ignorišu
CREATE TABLE IF NOT EXISTS pixel_listings_active (
  scope       text,           -- 'main'
  x           smallint,
  y           smallint,
  seller_id   uuid,
  seller_name text,
  price       int,            -- cena po pikselu
  listed_at   timestamp,
  PRIMARY KEY ((scope), x, y)
);
