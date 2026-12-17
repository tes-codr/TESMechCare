# M1-8: invitations, password resets and email change — plan for approval

Status: **approved with changes and built for invitations and password reset (D-072, 17-Dec-2026).** Sections 3.3 (email change), 3.4 (emergency key rotation) and 3.5 (outbox clean-up), and the email-change and outbox parts of the SQL below, are **not started**: they moved to M1-8b in M6, after M1-9. The approved migration is `apps/api/prisma/migrations/20261217130000_m1_8_invitations_resets/migration.sql`; it differs from the SQL below as D-072 (C) says (`usable` also needs an active tenant and an invited membership; `memberships.contact_phone`, clean emails and one membership per email per tenant). Based on the M1-8 rules of 17-Dec-2026, D-012, D-038, D-049, D-062, D-064, D-069, D-070 and architecture 3.2, 3.11, 3.12, 5 and 8.2. MFA parts of M1-8 moved to M1-7 in M6 (D-071).

## 1. Common rules

- **Tokens:** 256 random bits (`newToken()`), stored only as SHA-256 hashes. The raw token is only in the encrypted outbox payload (D-069).
- **Links** are built from `APP_URL`, never from the Host header:
  - `/accept-invitation#token=…`
  - `/reset-password#token=…`
  - `/confirm-email#token=…`
- **Opening a link changes nothing.** The page reads the token from the fragment, removes it from the address bar (`history.replaceState`), and sends it only in a POST body. No endpoint takes a token in its path or query string. Email scanners that open links therefore cause no change.
- **One transaction per change:** each change, its email (`queueAuthEmail`) and its audit entry commit together. The queue job is added after the commit; if it is lost, the sweep finds the row within a minute.
- **Nothing secret is recorded:** no token, password or typed unknown email in logs or audit. Request counters use hashed keys.
- **Single use under concurrency:** every link is used through `SELECT … FOR UPDATE` inside the transaction that consumes it. Two simultaneous requests: the second waits, then finds the link used.

## 2. Endpoints

| Endpoint | Session | Result |
|---|---|---|
| `POST /auth/password/forgot` `{email}` | none | `202 {}` always, after a fixed minimum time |
| `POST /auth/password/reset` `{token, newPassword}` | none | `204`; `400 VALIDATION_FAILED` (link still usable); `400 LINK_INVALID` |
| `POST /auth/invitations/inspect` `{token}` | optional | `200 {tenantName, email, account: 'new' \| 'existing', signedInAs: 'none' \| 'invitee' \| 'other'}` or `400 LINK_INVALID` |
| `POST /auth/invitations/accept` `{token, name?, password?}` | optional | `204`; `401 SIGN_IN_REQUIRED`; `409 INVITATION_FOR_OTHER_ACCOUNT`; `400 LINK_INVALID` |
| `POST /memberships/{id}/invite` (create or re-send) | tenant, `memberships.invite` | `202 {}` always |
| `POST /auth/email/change` `{newEmail}` | yes, re-authenticated within 5 minutes | `202 {}`; `403 REAUTHENTICATION_REQUIRED` |
| `POST /auth/email/confirm` `{token}` | optional | `204`; `400 LINK_INVALID` |

New error codes: `LINK_INVALID` (one response for unknown, used, cancelled or expired links), `SIGN_IN_REQUIRED`, `INVITATION_FOR_OTHER_ACCOUNT`.

Screens: Accept invitation, Forgot password, Reset password, Confirm email change, and an email section in My account. The email section asks for the password again when re-authentication is older than 5 minutes.

## 3. Flows

### 3.1 Password reset (rules 2 to 5)

1. **Forgot** (`mc_auth`):
   1. Check the reset-request limits by account (hashed typed email) and by IP address. These use their own counters and never count toward the sign-in lock.
   2. Look up the user.
   3. If the user exists and is active, in one transaction:
      - lock the user row (`FOR UPDATE`, so two requests in the same moment queue);
      - set `cancelled_at` on every open reset;
      - insert a new reset (expires after `passwordResetLinkMinutes`, 30);
      - queue a `password_reset` email;
      - audit `auth.password_reset_requested`.

      Unknown and deactivated emails do nothing.
   4. Every outcome waits until 600 ms have passed since the request began, then returns `202`. The job is added after the response, so timing does not show whether an account exists.
2. **Reset:**
   1. Check the new password: 12 to 256 characters.
   2. Read the link without locking it; if it is unusable, return `LINK_INVALID`.
   3. Run the breached-password check (outside transactions, 3 seconds).
   4. Hash the new password.

   A refused password returns `VALIDATION_FAILED`, and the link is **not** used. Then one transaction:
   1. lock the reset (`FOR UPDATE`, still unused, not cancelled, not expired);
   2. set the password;
   3. set `used_at`;
   4. cancel every other open reset and open email change of the user;
   5. revoke every session (`password_reset`);
   6. audit `auth.password_reset`.

   After the commit, the user's sign-in failure counts (account key and user key) are cleared. **The user is not signed in**; the page goes to Sign in with a notice.

### 3.2 Invitations (rules 6 and 7)

1. **Create or re-send** (`mc_app`, `withTenant`):
   1. Check permission `memberships.invite`.
   2. Check `canAssignRole` for every role on the membership.
   3. A distributor admin may invite only into its own distributor; full `AccessScope` comes in M1-11.
   4. The membership must be `invited` with no user.
   5. In one transaction:
      - lock the membership row;
      - cancel the open invitation (`cancelled_at`);
      - insert a new one (`invitationLinkDays`, 7);
      - queue an `invitation` email to `contact_email`;
      - audit `invitation.sent`.
   6. The response is always `202 {}`. The inviter never learns whether the email has an account.
2. **Inspect** (`mc_auth`, using the new lookup function `invitation_details`):
   1. Get the tenant name, the invited email and whether the link is usable.
   2. Get `account` (whether a user with that email exists) and `signedInAs` (from the session, if any).

   Only someone holding the link, which went to that email, sees this.
3. **Accept:**
   - **No user with the invited email** (a new person): `name` and `password` are required (12 to 256 characters, breach check first, outside transactions). One `mc_auth` transaction:
     1. insert the user and the password identity;
     2. `SELECT … FROM app.accept_invitation(hash, newUserId)`;
     3. **if it returns no row, raise and roll back**, so the user and the identity disappear with it;
     4. audit.

     Not signed in afterwards; the page goes to Sign in. A second simultaneous accept fails on the unique email or the invitation lock.
   - **An existing user:**
     - signed in as that email: `accept_invitation(hash, session user)` in one transaction, then the new organisation appears in *Choose organisation*;
     - not signed in: `401 SIGN_IN_REQUIRED` ("Sign in as … to accept"). The link alone never opens an account;
     - signed in as someone else: `409 INVITATION_FOR_OTHER_ACCOUNT` ("This invitation is for … Sign out and sign in with that account").

### 3.3 Email change (rule 8)

1. **Request:**
   1. The session's `reauthenticated_at` must be within `reauthenticationMinutes` (5); otherwise `403 REAUTHENTICATION_REQUIRED`.
   2. Normalise the new address.
   3. If it belongs to any user (including this one), return the same `202` and change nothing.
   4. Otherwise one `mc_auth` transaction:
      - lock the user row;
      - cancel any open change;
      - insert the request (expires after `emailChangeLinkMinutes`);
      - queue `email_change_confirm` to the **new** address and `email_change_notice` to the **old** one;
      - set `old_email_notified_at`;
      - audit `auth.email_change_requested`.
2. **Confirm:** one transaction:
   1. lock the request (open, not expired);
   2. update `users.email`. If the address was taken in the meantime, the unique constraint fails: cancel the request and return `LINK_INVALID`;
   3. set `confirmed_at`;
   4. revoke every session of the user **except the one confirming**, if it is that user's;
   5. cancel open resets;
   6. audit `auth.email_change_confirmed`.

### 3.4 Emergency key rotation (rule 10; architecture 8.2)

The command is `pnpm --filter @machinecare/api auth-email:rotate-emergency --exposed <key id> [--confirm]`. It runs on a server with the app's own roles and is audited with no tenant.

1. It refuses to run while `<key id>` is still the **first** key in `AUTH_EMAIL_KEYS`, so a new key must already be deployed.
2. **By default it only counts:**
   - payloads still under the exposed key;
   - unused password resets;
   - open email changes;
   - pending invitations, per tenant.
3. **With `--confirm`:**
   1. **`mc_auth`:** clear `payload_enc` and set `failed_at` on rows under the exposed key; cancel every unused reset; cancel every open email change.
   2. **Invitations, in every tenant, without a new grant:** `mc_platform` lists tenant IDs (it already reads `tenants`). Then, for each tenant, `withTenant(app, tenantId)` runs `UPDATE app.invitations SET cancelled_at = now() WHERE accepted_at IS NULL AND cancelled_at IS NULL`. `mc_app` already has `UPDATE (cancelled_at)` under the standard tenant policy. Each tenant is a separate transaction with a `system` audit entry; one final no-tenant audit entry gives the totals.
   3. It prints the counts changed, never a token or address.

### 3.5 Clean-up of finished outbox rows (rule 11)

A daily worker job, as `mc_auth`, runs `DELETE FROM app.auth_email_outbox WHERE coalesce(sent_at, failed_at) < now() - interval '30 days'`. The row policy below makes any other delete remove nothing, so the job cannot delete unsent or recent rows even if its query is wrong. This closes the known issue on retention.

## 4. Migration SQL (not run)

`apps/api/prisma/migrations/2026121xxxxxxx_m1_8_invitations_resets/migration.sql`:

```sql
-- M1-8: invitations, password resets and email change. New migration (D-062).

-- 1. A request can be cancelled; one open reset, email change and invitation at a time.
ALTER TABLE app.password_resets
  ADD COLUMN cancelled_at timestamptz,
  ADD CONSTRAINT password_resets_used_or_cancelled CHECK (num_nonnulls(used_at, cancelled_at) <= 1);
CREATE UNIQUE INDEX password_resets_one_open ON app.password_resets (user_id)
  WHERE used_at IS NULL AND cancelled_at IS NULL;

ALTER TABLE app.email_change_requests
  ADD COLUMN cancelled_at timestamptz,
  ADD CONSTRAINT email_change_confirmed_or_cancelled CHECK (num_nonnulls(confirmed_at, cancelled_at) <= 1);
CREATE UNIQUE INDEX email_change_requests_one_open ON app.email_change_requests (user_id)
  WHERE confirmed_at IS NULL AND cancelled_at IS NULL;

CREATE UNIQUE INDEX invitations_one_open ON app.invitations (tenant_id, membership_id)
  WHERE accepted_at IS NULL AND cancelled_at IS NULL;

-- 2. The invitation page shows the organisation's name before the person belongs to it.
--    mc_lookup reads only tenant names, through one function that returns at most one row.
GRANT SELECT (id, name) ON app.tenants TO mc_lookup;
CREATE POLICY lookup_invitation_tenant ON app.tenants FOR SELECT TO mc_lookup USING (true);

CREATE FUNCTION app.invitation_details(p_token_hash bytea)
  RETURNS TABLE (tenant_name text, email app.citext, usable boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, pg_temp
  AS $$
    SELECT t.name, i.email, (i.expires_at > now())
    FROM app.invitations i JOIN app.tenants t ON t.id = i.tenant_id
    WHERE i.token_hash = p_token_hash AND i.accepted_at IS NULL AND i.cancelled_at IS NULL
    LIMIT 1
  $$;
-- Privileges before the hand-over (D-063).
REVOKE EXECUTE ON FUNCTION app.invitation_details(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invitation_details(bytea) TO mc_auth;
GRANT CREATE ON SCHEMA app TO mc_lookup;
ALTER FUNCTION app.invitation_details(bytea) OWNER TO mc_lookup;
REVOKE CREATE ON SCHEMA app FROM mc_lookup;

-- 3. Finished outbox rows are deleted after 30 days; the row policy enforces it (rule 11).
GRANT DELETE ON app.auth_email_outbox TO mc_auth;
CREATE POLICY auth_delete_finished ON app.auth_email_outbox FOR DELETE TO mc_auth
  USING (coalesce(sent_at, failed_at) < now() - interval '30 days');
```

**Effects:**
- **Lookup functions:** the inventory test (architecture 3.12 table) gains `invitation_details`, owned by `mc_lookup` with EXECUTE for `mc_auth` only. The snapshot and replay tests cover the rest.
- **Before running:** I will count open duplicates in the local and test databases (resets, email changes, invitations per membership). The unique indexes would fail on duplicates; if any exist, I will show them first.
- **Prisma:** `schema.prisma` gains the two `cancelled_at` columns and three partial indexes; `migrate diff` must stay empty.

## 5. New settings and dependencies

Platform settings, with values to confirm:
- `invitationLinkDays` = **7** (rule 7);
- `emailChangeLinkMinutes` = **1440** (24 hours; proposed);
- `resetRequestLimits` = **3 per account and 20 per IP address per hour** (proposed). These are separate from `signInLimits` and never lock sign-in.

Existing settings used: `passwordResetLinkMinutes` (30) and `reauthenticationMinutes` (5).

**No new dependencies.**

## 6. Tests (database, HTTP and Playwright)

- **Opening links:** opening a link (GET) changes nothing.
- **Single use:** each link works once, also with two concurrent POSTs.
- **Reset requests:**
  - a new reset cancels the older one;
  - known, unknown and deactivated emails give an identical response and take at least the minimum time;
  - reset requests are limited by account and IP, and never lock sign-in.
- **Completing a reset:**
  - a refused password (short or breached) leaves the link usable;
  - the breach check runs with no transaction open;
  - a completed reset ends all sessions, cancels open resets and email changes, clears failure counts, and does not sign in.
- **Accepting an invitation:**
  - a new person's user and acceptance roll back together when `accept_invitation` returns no row (for example, the person is a TES admin, or the membership is no longer invited);
  - an existing user cannot accept without signing in as the invited email;
  - another account gets the clear message.
- **Sending an invitation:**
  - the inviter's response is the same for new and existing emails;
  - permission and `canAssignRole` are checked (a distributor admin cannot invite a staff role);
  - re-sending cancels the old link;
  - links expire after 7 days.
- **Email change:**
  - needs re-authentication within 5 minutes;
  - an address in use gives the same response and changes nothing;
  - the old address is notified;
  - confirming ends other sessions and cancels resets.
- **Commits and logs:**
  - each change, its email and its audit entry commit or roll back together;
  - no token, password or typed unknown email in logs or audit.
- **Emergency rotation command:**
  - counts only, without `--confirm`;
  - refuses while the exposed key is first;
  - cancels invitations in every tenant through `mc_app`, with no new grant (privilege test).
- **Outbox clean-up:** `mc_auth` can delete only sent or failed rows older than 30 days (policy test, including unsent and recent rows surviving a broad `DELETE`).
- **Playwright journey:** accept an invitation, set a password, sign in, and end its sessions.
