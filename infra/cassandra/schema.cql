CREATE KEYSPACE IF NOT EXISTS pixelboard
  WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1};

USE pixelboard;

CREATE TABLE IF NOT EXISTS users_by_username (
  username_lower text PRIMARY KEY,
  user_id        uuid,
  username       text,
  password_hash  text,
  role           text,
  created_at     timestamp
);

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

CREATE TABLE IF NOT EXISTS moves_by_time (
  bucket    text,
  placed_at timestamp,
  seq       int,
  x         smallint,
  y         smallint,
  color     tinyint,
  user_id   uuid,
  PRIMARY KEY ((bucket), placed_at, seq)
) WITH CLUSTERING ORDER BY (placed_at ASC, seq ASC);

CREATE TABLE IF NOT EXISTS heatmap_total (
  grid   text,
  cell_x smallint,
  cell_y smallint,
  moves  counter,
  PRIMARY KEY ((grid), cell_x, cell_y)
);

CREATE TABLE IF NOT EXISTS activity_by_hour (
  day   date,
  hour  tinyint,
  moves counter,
  PRIMARY KEY ((day), hour)
);

CREATE TABLE IF NOT EXISTS color_usage_daily (
  day   date,
  color tinyint,
  uses  counter,
  PRIMARY KEY ((day), color)
);

CREATE TABLE IF NOT EXISTS zone_locks_by_month (
  month          text,
  locked_at      timestamp,
  zone_id        uuid,
  owner_id       uuid,
  owner_name     text,
  x1 smallint, y1 smallint, x2 smallint, y2 smallint,
  expires_at     timestamp,
  released_at    timestamp,
  release_reason text,
  PRIMARY KEY ((month), locked_at, zone_id)
) WITH CLUSTERING ORDER BY (locked_at DESC, zone_id ASC);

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

CREATE TABLE IF NOT EXISTS zone_locks_active (
  scope      text,
  zone_id    uuid,
  owner_id   uuid,
  owner_name text,
  x1 smallint, y1 smallint, x2 smallint, y2 smallint,
  locked_at  timestamp,
  expires_at timestamp,
  PRIMARY KEY ((scope), zone_id)
);

CREATE TABLE IF NOT EXISTS wallets (
  scope   text,
  user_id uuid,
  balance int,
  PRIMARY KEY ((scope), user_id)
);

CREATE TABLE IF NOT EXISTS credit_ledger_by_user (
  user_id       uuid,
  created_at    timestamp,
  tx_id         uuid,
  kind          text,
  amount        int,
  balance_after int,
  details       text,
  PRIMARY KEY ((user_id), created_at, tx_id)
) WITH CLUSTERING ORDER BY (created_at DESC, tx_id ASC);

CREATE TABLE IF NOT EXISTS canvas_snapshots (
  scope          text,
  taken_at       timestamp,
  snapshot_id    uuid,
  canvas_version bigint,
  last_stream_id text,
  width          smallint,
  height         smallint,
  data           blob,
  PRIMARY KEY ((scope), taken_at)
) WITH CLUSTERING ORDER BY (taken_at DESC);

DROP TABLE IF EXISTS pixel_ownership_active;
DROP TABLE IF EXISTS pixel_listings_active;
