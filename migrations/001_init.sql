-- Kerb MVP schema. Postgres 16 (PGlite in dev/tests).

CREATE TABLE IF NOT EXISTS quotes (
  id          TEXT PRIMARY KEY,
  ticker      TEXT NOT NULL,
  side        TEXT NOT NULL,
  body        JSONB NOT NULL,
  geo_country TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS attestations (
  hash        TEXT PRIMARY KEY,           -- keccak256 of the signature; no identity stored
  wallet      TEXT NOT NULL,
  country     TEXT NOT NULL,
  nonce       TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (wallet, nonce)
);

CREATE TABLE IF NOT EXISTS builds (
  id            TEXT PRIMARY KEY,
  quote_id      TEXT NOT NULL REFERENCES quotes(id),
  wallet        TEXT NOT NULL,
  status        TEXT NOT NULL,
  payload_hash  TEXT UNIQUE,
  body          JSONB NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS builds_wallet ON builds (wallet, created_at DESC);

-- One row per reported transaction hash. A build may see a replacement (speed-up) hash; only one can settle.
CREATE TABLE IF NOT EXISTS submissions (
  id              TEXT PRIMARY KEY,
  build_id        TEXT NOT NULL REFERENCES builds(id),
  tx_hash         TEXT NOT NULL UNIQUE,
  status          TEXT NOT NULL,           -- pending | confirmed | reverted | dropped | rejected
  detail          TEXT,
  block_number    BIGINT,
  reconciliation  JSONB,
  attempts        INT NOT NULL DEFAULT 0,
  next_check_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS submissions_pending ON submissions (status, next_check_at);
CREATE UNIQUE INDEX IF NOT EXISTS submissions_one_settled_per_build ON submissions (build_id) WHERE status IN ('confirmed', 'reverted');

CREATE TABLE IF NOT EXISTS receipts (
  id          TEXT PRIMARY KEY,
  build_id    TEXT NOT NULL UNIQUE REFERENCES builds(id),
  tx_hash     TEXT NOT NULL,
  body        JSONB NOT NULL,
  body_hash   TEXT NOT NULL,
  signer      TEXT NOT NULL,
  signature   TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Written legal sign-off. Routing needs ROUTING_ENABLED=true AND an unrevoked row covering the caller's region.
CREATE TABLE IF NOT EXISTS legal_gate (
  id               TEXT PRIMARY KEY,
  scope            TEXT NOT NULL,          -- 'routing:global'
  allowed_regions  TEXT[] NOT NULL,        -- ISO 3166-1 alpha-2
  opinion_hash     TEXT NOT NULL,          -- sha256 of the signed opinion (stored off-system)
  signed_by        TEXT NOT NULL,          -- role label, not a person's name
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at       TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_log (
  id          BIGSERIAL PRIMARY KEY,
  actor       TEXT NOT NULL,
  action      TEXT NOT NULL,
  detail      JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
