-- M1-5 (d): auth email queue (D-049, D-060 (5), D-069). A new migration: the M1 migration is
-- frozen (D-062). Design: docs/design/m1-5d-auth-email-queue.md, approved 17-Dec-2026.

-- 1. New columns ---------------------------------------------------------------------------
ALTER TABLE app.auth_email_outbox
  ADD COLUMN token_expires_at timestamptz,
  ADD COLUMN failed_at        timestamptz,
  -- Which key in the keyring encrypted payload_enc. Kept after the payload is removed.
  ADD COLUMN payload_key_id   text CHECK (payload_key_id ~ '^[a-z0-9]{1,16}$');
-- The only retry schedule: a claim moves it 2 minutes ahead, a failure by the backoff.
ALTER TABLE app.auth_email_outbox ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now();

-- 2. Rules the database enforces (the table is empty in every database) -------------------
ALTER TABLE app.auth_email_outbox
  -- Sent and finally failed are exclusive.
  ADD CONSTRAINT auth_email_outbox_sent_or_failed CHECK (num_nonnulls(sent_at, failed_at) <= 1),
  -- A final failure removes the token, as sending does (existing CHECK for sent_at).
  ADD CONSTRAINT auth_email_outbox_failed_cleared CHECK (failed_at IS NULL OR payload_enc IS NULL),
  -- An encrypted payload always says which key encrypted it.
  ADD CONSTRAINT auth_email_outbox_payload_key CHECK (payload_enc IS NULL OR payload_key_id IS NOT NULL),
  -- Emails that carry a link have an expiry; notices have none.
  ADD CONSTRAINT auth_email_outbox_token_expiry CHECK (
    (kind IN ('invitation', 'password_reset', 'email_change_confirm')) = (token_expires_at IS NOT NULL)
  ),
  ADD CONSTRAINT auth_email_outbox_attempts CHECK (attempts >= 0);

-- 3. Updates can only move forward --------------------------------------------------------
-- Column grants (6) stop anyone changing kind, to_email, token_expires_at, payload_key_id or
-- created_at. This trigger covers what grants cannot: the payload can only be removed, never
-- replaced; sent_at and failed_at never change once set; attempts never decreases.
CREATE FUNCTION app.auth_email_outbox_forward_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.payload_enc IS NOT NULL AND NEW.payload_enc IS DISTINCT FROM OLD.payload_enc THEN
    RAISE EXCEPTION 'auth_email_outbox.payload_enc can only be removed' USING ERRCODE = '23514';
  END IF;
  IF (OLD.sent_at IS NOT NULL AND NEW.sent_at IS DISTINCT FROM OLD.sent_at)
     OR (OLD.failed_at IS NOT NULL AND NEW.failed_at IS DISTINCT FROM OLD.failed_at) THEN
    RAISE EXCEPTION 'auth_email_outbox: sent_at and failed_at cannot change once set' USING ERRCODE = '23514';
  END IF;
  IF NEW.attempts < OLD.attempts THEN
    RAISE EXCEPTION 'auth_email_outbox.attempts cannot decrease' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
-- Global default privileges already revoke EXECUTE from PUBLIC (D-054); a trigger runs its
-- function without an EXECUTE check, so no role needs it.
CREATE TRIGGER auth_email_outbox_forward_only
  BEFORE UPDATE ON app.auth_email_outbox
  FOR EACH ROW EXECUTE FUNCTION app.auth_email_outbox_forward_only();

-- 4. Indexes for the worker, the sweep and the expiry job ---------------------------------
CREATE INDEX auth_email_outbox_pending ON app.auth_email_outbox (next_attempt_at)
  WHERE sent_at IS NULL AND failed_at IS NULL;
CREATE INDEX auth_email_outbox_expiring ON app.auth_email_outbox (token_expires_at)
  WHERE payload_enc IS NOT NULL;

-- 5. Row-level security: each role queues only its own kinds ------------------------------
ALTER TABLE app.auth_email_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.auth_email_outbox FORCE ROW LEVEL SECURITY;
-- Tenant code and the platform queue only invitations, which always carry a payload.
CREATE POLICY tenant_insert ON app.auth_email_outbox FOR INSERT TO mc_app, mc_platform
  WITH CHECK (kind = 'invitation' AND payload_enc IS NOT NULL);
-- mc_auth queues its own kinds: notices, and links that always carry a payload.
CREATE POLICY auth_insert ON app.auth_email_outbox FOR INSERT TO mc_auth
  WITH CHECK (kind IN ('email_change_notice', 'mfa_reset_notice')
    OR (kind IN ('password_reset', 'email_change_confirm') AND payload_enc IS NOT NULL));
CREATE POLICY auth_read ON app.auth_email_outbox FOR SELECT TO mc_auth USING (true);
CREATE POLICY auth_update ON app.auth_email_outbox FOR UPDATE TO mc_auth USING (true) WITH CHECK (true);

-- 6. Column grants instead of whole-table grants -----------------------------------------
-- Inserters cannot set sent_at, failed_at, attempts, next_attempt_at or created_at, so a row
-- always starts unsent, due now, with no attempts. mc_auth updates only delivery columns.
REVOKE INSERT ON app.auth_email_outbox FROM mc_app, mc_platform;
GRANT INSERT (id, kind, to_email, payload_enc, payload_key_id, token_expires_at)
  ON app.auth_email_outbox TO mc_app, mc_platform;
GRANT INSERT (id, kind, to_email, payload_enc, payload_key_id, token_expires_at)
  ON app.auth_email_outbox TO mc_auth;
REVOKE UPDATE ON app.auth_email_outbox FROM mc_auth;
GRANT UPDATE (payload_enc, sent_at, failed_at, attempts) ON app.auth_email_outbox TO mc_auth;
GRANT UPDATE (next_attempt_at) ON app.auth_email_outbox TO mc_auth;
