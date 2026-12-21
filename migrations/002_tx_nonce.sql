-- Remember the wallet nonce of each reported transaction so a speed-up/cancel (same nonce, new hash) can be told
-- apart from a dropped transaction.
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS tx_nonce BIGINT;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS wallet TEXT;
