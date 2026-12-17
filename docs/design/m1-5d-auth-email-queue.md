# M1-5 (d): auth email queue: design for approval

Status: **approved with corrections on 17-Dec-2026, and built (D-069).** This page keeps the proposal as it was reviewed. Where it differs, the corrections win, and the final versions are elsewhere:
- **Final SQL:** `apps/api/prisma/migrations/20261217120000_m1_5_auth_email_outbox/migration.sql`. It adds `next_attempt_at`, row-level security with per-role kinds, and an `mc_auth` INSERT grant.
- **Final worker behaviour:** D-069. A short claim replaces `FOR UPDATE SKIP LOCKED`; results are recorded only while the claim holds; `next_attempt_at` is the only retry schedule, over 8 attempts; delivery is at least once.
- **Rotation steps, including the emergency steps:** `docs/architecture.md` 8.2.

Based on D-049, D-060 (5) and architecture 3.2, 3.11, 3.12 and 8.2.

## 1. What the queue does

1. Code that creates a sign-in email works in its own transaction:
   - `mc_app` for invitations;
   - `mc_platform` for the first tenant admin;
   - `mc_auth` never inserts.

   It inserts one `auth_email_outbox` row through a new db-layer function, `insertAuthEmail()`. The raw token is only ever stored encrypted in `payload_enc`; the database keeps only its hash elsewhere (`invitations.token_hash` and so on).
2. After the commit, a BullMQ job is added to the global `auth-email` queue. The job carries **only the row ID**.
3. The worker, connected as `mc_auth`:
   - locks the row (`FOR UPDATE SKIP LOCKED`);
   - stops if the row is sent, failed or expired;
   - decrypts the payload, sends through SMTP (Mailpit locally) or SES;
   - sets `sent_at = now()` and `payload_enc = NULL`, in one statement.
4. **Failed attempt:** `attempts + 1`, and the error is logged with the row ID and kind, never the token, address or payload. BullMQ retries with exponential backoff.
5. **Final failure:** after 5 attempts (**confirm**), `failed_at = now()` and `payload_enc = NULL`.
6. **Expiry:** a job every 5 minutes, running as `mc_auth`, sets `payload_enc = NULL` where `token_expires_at <= now()`. The worker also refuses to send an expired token and clears it.
7. **Lost jobs:** a sweep every 5 minutes re-queues rows that are unsent, not failed, not expired and older than 2 minutes, in case a job was lost (for example if Redis restarted). It is safe to run twice, because the worker locks and re-checks each row.

## 2. Migration SQL (not run)

```sql
-- M1-5 (d): auth email queue (D-049, D-060 (5)). New migration; the M1 migration is frozen (D-062).

-- 2.1 New columns -------------------------------------------------------------------------
ALTER TABLE app.auth_email_outbox
  ADD COLUMN token_expires_at timestamptz,
  ADD COLUMN failed_at        timestamptz,
  -- Which key in the keyring encrypted payload_enc (section 3). Kept after the payload is
  -- removed, to show which key was used.
  ADD COLUMN payload_key_id   text CHECK (payload_key_id ~ '^[a-z0-9]{1,16}$');

-- 2.2 Rules the database enforces (the table is empty in every database today) ------------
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

-- 2.3 Updates by mc_auth can only move forward --------------------------------------------
-- Column grants (2.5) already stop mc_auth changing kind, to_email, token_expires_at,
-- payload_key_id or created_at. This trigger covers what grants cannot express: the payload
-- can only be removed, never replaced; sent_at and failed_at, once set, never change; and
-- attempts never decreases.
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
-- Global default privileges already revoke EXECUTE from PUBLIC (D-054); no role needs it,
-- because a trigger runs its function without an EXECUTE check.
CREATE TRIGGER auth_email_outbox_forward_only
  BEFORE UPDATE ON app.auth_email_outbox
  FOR EACH ROW EXECUTE FUNCTION app.auth_email_outbox_forward_only();

-- 2.4 Indexes for the worker, the sweep and the expiry job ---------------------------------
CREATE INDEX auth_email_outbox_pending ON app.auth_email_outbox (created_at)
  WHERE sent_at IS NULL AND failed_at IS NULL;
CREATE INDEX auth_email_outbox_expiring ON app.auth_email_outbox (token_expires_at)
  WHERE payload_enc IS NOT NULL;

-- 2.5 Column grants instead of whole-table grants -----------------------------------------
-- Inserters cannot set sent_at, failed_at, attempts or created_at, so a row always starts
-- unsent with no attempts. mc_auth updates only the delivery columns.
REVOKE INSERT ON app.auth_email_outbox FROM mc_app, mc_platform;
GRANT INSERT (id, kind, to_email, payload_enc, payload_key_id, token_expires_at)
  ON app.auth_email_outbox TO mc_app, mc_platform;
REVOKE UPDATE ON app.auth_email_outbox FROM mc_auth;
GRANT UPDATE (payload_enc, sent_at, failed_at, attempts) ON app.auth_email_outbox TO mc_auth;
```

**Effects:**
- **Prisma and the db layer:**
  - `schema.prisma` is refreshed with `db pull`, and `migrate diff` must then be empty.
  - Because Prisma sends `created_at` and `attempts` itself, `auth_email_outbox` joins D-066: inserts go only through `insertAuthEmail()`, the ESLint ban covers this model, and `prisma-defaults.db.test.ts` gets one exception naming that function.
- **Changed test:** in `schema-review.db.test.ts`, `mc_app` inserting with `sent_at` is now refused by the column grant (42501) instead of the CHECK (23514). The test keeps its purpose, "an inserter cannot create a sent row", and asserts the new code. The CHECK itself stays covered by a test that updates a row as `mc_auth`.

## 3. Encryption key: storage and rotation

| Item | Design |
|---|---|
| Algorithm | AES-256-GCM through Node `crypto`, with a random 12-byte nonce and a 16-byte tag. No home-made cryptography (8.1) |
| Stored format | `payload_enc` = version byte `0x01` ‖ nonce ‖ ciphertext ‖ tag. `payload_key_id` names the key |
| Binding | Additional authenticated data = `auth_email_outbox:<row id>:<kind>:<to_email>`. A payload copied into another row, or an address changed directly in the database, fails decryption, so nothing is sent |
| Key separate from MFA | A new keyring, `AUTH_EMAIL_KEYS`, not `MFA_ENCRYPTION_KEY`: these payloads live for hours or days, while MFA secrets live for years, so the two are rotated on different schedules and a leak of one never exposes the other |
| Format | `AUTH_EMAIL_KEYS=<id>:<base64 32 bytes>[,<id>:<base64 32 bytes>…]`. The **first** key encrypts; every listed key can decrypt. IDs are short lower-case names such as `k1` |
| Local | `pnpm setup:local add-missing` appends `AUTH_EMAIL_KEYS=k1:<random>` (one new generator rule for this name; tested like the others). It is never printed |
| Production | One AWS Secrets Manager secret per environment, given to the API and worker as `AUTH_EMAIL_KEYS` (8.4). Only those two processes receive it, and the database never sees a key |
| Start-up check | The API and worker refuse to start if the keyring is missing, a key is not exactly 32 bytes, an ID repeats or is malformed. The error names `AUTH_EMAIL_KEYS` and the problem, never a value (tested) |

**Planned rotation (for example yearly):**
1. Generate `k2` and deploy with `AUTH_EMAIL_KEYS=k2:…,k1:…`. New rows use `k2`, and the worker still decrypts `k1` rows.
2. Wait until no row still holds a `k1` payload. Check with `SELECT count(*) FROM app.auth_email_outbox WHERE payload_key_id = 'k1' AND payload_enc IS NOT NULL`. Payloads disappear when sent, failed or expired, so this takes at most the longest link lifetime: the invitation expiry, which M1-8 must set (**confirm**, for example 7 days).
3. Deploy with `AUTH_EMAIL_KEYS=k2:…`. Nothing is re-encrypted, because the data is short-lived.

**Emergency rotation (key exposed):**
1. Deploy with `k2` first.
2. Immediately clear every `k1` payload: `UPDATE … SET payload_enc = NULL WHERE payload_key_id = 'k1'` (as `mc_auth`, allowed by the trigger).
3. Mark those rows failed.

Their links never arrive; users request a new reset, and admins resend invitations. A database copy alone never exposes tokens: stored tokens are hashes, and payloads need the key.

## 4. Code to build after approval

- **`insertAuthEmail(tx, { kind, toEmail, token, tokenExpiresAt })`** in `src/common/db/inserts.ts`:
  - encrypts with the current key;
  - generates the ID in code, with no `RETURNING`;
  - leaves `token_expires_at` empty for notices.
- **`AuthEmailKeyring`:** parses and checks `AUTH_EMAIL_KEYS`, and encrypts and decrypts with AAD.
- **Worker (`auth-email` queue, `mc_auth`):** send, retry, final failure, the expiry job and the lost-job sweep. Sending is through nodemailer to Mailpit locally; SES comes with deployment.
- **Tests (database and Mailpit):**
  - an email reaches Mailpit and the payload is then NULL;
  - the payload is removed on expiry and on final failure (D-060 (5));
  - a failed send increases `attempts`, and the log contains no token;
  - mc_app/mc_platform cannot set `sent_at`, `failed_at` or `attempts`;
  - `mc_auth` cannot replace a payload or un-send a row (trigger);
  - a payload moved to another row fails to decrypt;
  - a rotated keyring still decrypts old rows;
  - a bad keyring stops start-up without printing a key;
  - two workers on the same row send once.

## 5. Questions to confirm

1. Final failure after **5** attempts, with exponential backoff starting at 30 seconds.
2. Expiry job and lost-job sweep every **5 minutes**.
3. A separate keyring `AUTH_EMAIL_KEYS` rather than reusing `MFA_ENCRYPTION_KEY`.
4. The column grants in 2.5, which tighten today's whole-table INSERT and UPDATE grants, and the resulting change to the `schema-review` test.
