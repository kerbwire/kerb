-- One-time setup by the database owner on a dedicated, migrated trading database.
-- Roles cannot log in until the operator provisions separate credentials privately.
-- Stop on any existing object or unexpected grant. Never use the migration owner at runtime.
BEGIN;
DO $$
BEGIN
  IF (SELECT array_agg(name ORDER BY name) FROM public.schema_migrations) IS DISTINCT FROM
    ARRAY['001_init.sql','002_tx_nonce.sql','003_premium_history.sql','004_submission_evidence.sql','005_repair_double_encoded_json.sql']::text[]
  THEN RAISE EXCEPTION 'Unexpected trading schema'; END IF;
END $$;
CREATE ROLE kerb_trade NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE kerb_monitor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
ALTER ROLE kerb_monitor SET default_transaction_read_only = on;
ALTER ROLE kerb_monitor SET statement_timeout = '5s';
ALTER ROLE kerb_trade SET search_path = pg_catalog, public;
ALTER ROLE kerb_monitor SET search_path = pg_catalog, public;
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO kerb_trade, kerb_monitor', current_database());
  IF has_schema_privilege('kerb_trade', 'public', 'CREATE') OR has_schema_privilege('kerb_monitor', 'public', 'CREATE')
  THEN RAISE EXCEPTION 'Use an isolated schema without public create grants'; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO kerb_trade, kerb_monitor;
GRANT SELECT (name) ON public.schema_migrations TO kerb_trade;
GRANT SELECT ON public.premium_obs TO kerb_trade;
GRANT SELECT, INSERT ON public.quotes, public.builds, public.submissions, public.receipts, public.settings, public.legal_gate TO kerb_trade;
-- The conflict target for replay-safe inserts requires read access to the hash column.
GRANT INSERT, SELECT (hash) ON public.attestations TO kerb_trade;
GRANT UPDATE (status, payload_hash, body, expires_at) ON public.builds TO kerb_trade;
GRANT UPDATE (status, detail, block_number, reconciliation, attempts, next_check_at, updated_at, tx_nonce, wallet, settlement_evidence) ON public.submissions TO kerb_trade;
GRANT UPDATE (value, updated_at) ON public.settings TO kerb_trade;
GRANT UPDATE (revoked_at) ON public.legal_gate TO kerb_trade;
GRANT INSERT (actor, action, detail), SELECT (id) ON public.audit_log TO kerb_trade;
GRANT USAGE ON SEQUENCE public.audit_log_id_seq TO kerb_trade;

-- Only two flags leave this view. No wallet, hash, receipt or build identifiers.
CREATE VIEW public.kerb_monitor_queue WITH (security_barrier = true) AS
  SELECT count(*) > 0 AS active,
         count(*) FILTER (WHERE s.created_at < now() - interval '10 minutes') > 0 AS stuck
    FROM public.submissions s
   WHERE s.status = 'pending'
      OR (s.status IN ('confirmed', 'reverted') AND NOT EXISTS
         (SELECT 1 FROM public.receipts r WHERE r.build_id = s.build_id));
REVOKE ALL ON public.kerb_monitor_queue FROM PUBLIC;
GRANT SELECT ON public.kerb_monitor_queue TO kerb_monitor;
GRANT SELECT (id, action) ON public.audit_log TO kerb_monitor;
DO $$
BEGIN
  IF has_any_column_privilege('kerb_monitor','public.submissions','SELECT') OR
     has_any_column_privilege('kerb_monitor','public.receipts','SELECT') OR
     has_column_privilege('kerb_monitor','public.audit_log','detail','SELECT') OR
     has_table_privilege('kerb_trade','public.receipts','DELETE') OR
     has_any_column_privilege('kerb_trade','public.receipts','UPDATE')
  THEN RAISE EXCEPTION 'Unexpected existing privileges'; END IF;
END $$;
COMMIT;
