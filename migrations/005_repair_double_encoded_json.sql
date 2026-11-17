-- postgres 4 encoded pre-serialized JSON as a JSON string; restore encoded objects and arrays.
UPDATE quotes SET body = (body #>> '{}')::jsonb WHERE CASE WHEN jsonb_typeof(body) = 'string' AND left(body #>> '{}', 1) IN ('{', '[') THEN pg_input_is_valid(body #>> '{}', 'jsonb') ELSE false END;
UPDATE builds SET body = (body #>> '{}')::jsonb WHERE CASE WHEN jsonb_typeof(body) = 'string' AND left(body #>> '{}', 1) IN ('{', '[') THEN pg_input_is_valid(body #>> '{}', 'jsonb') ELSE false END;
UPDATE submissions SET reconciliation = (reconciliation #>> '{}')::jsonb WHERE CASE WHEN jsonb_typeof(reconciliation) = 'string' AND left(reconciliation #>> '{}', 1) IN ('{', '[') THEN pg_input_is_valid(reconciliation #>> '{}', 'jsonb') ELSE false END;
UPDATE receipts SET body = (body #>> '{}')::jsonb WHERE CASE WHEN jsonb_typeof(body) = 'string' AND left(body #>> '{}', 1) IN ('{', '[') THEN pg_input_is_valid(body #>> '{}', 'jsonb') ELSE false END;
UPDATE settings SET value = (value #>> '{}')::jsonb WHERE CASE WHEN jsonb_typeof(value) = 'string' AND left(value #>> '{}', 1) IN ('{', '[') THEN pg_input_is_valid(value #>> '{}', 'jsonb') ELSE false END;
UPDATE audit_log SET detail = (detail #>> '{}')::jsonb WHERE CASE WHEN jsonb_typeof(detail) = 'string' AND left(detail #>> '{}', 1) IN ('{', '[') THEN pg_input_is_valid(detail #>> '{}', 'jsonb') ELSE false END;
