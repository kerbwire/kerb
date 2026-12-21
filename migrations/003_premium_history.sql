-- Premium/discount history: one row per (minute, ticker, issuer listing), written by the board recorder.
-- Prices are USD per underlying share for a ~$100 probe trade. Either side may be missing when a pool only quotes
-- one direction, so the price and bps columns are nullable. Plain Postgres (no extensions), works on PGlite.

CREATE TABLE IF NOT EXISTS premium_obs (
  ts                 TIMESTAMPTZ NOT NULL,
  ticker             TEXT NOT NULL,
  symbol             TEXT NOT NULL,
  issuer             TEXT NOT NULL,
  reference_mid      NUMERIC,
  reference_stale_s  INT,
  buy_per_share      NUMERIC,
  sell_per_share     NUMERIC,
  buy_vs_ref_bps     NUMERIC,
  sell_vs_ref_bps    NUMERIC,
  shares_per_token   NUMERIC,
  session            TEXT NOT NULL CHECK (session IN ('regular', 'off_hours', 'weekend')),
  flags              TEXT[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (ticker, symbol, ts)
);

CREATE INDEX IF NOT EXISTS premium_obs_ticker_ts ON premium_obs (ticker, ts);
