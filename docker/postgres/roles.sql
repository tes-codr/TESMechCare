-- Local development only. Run once by docker/postgres/init/01-database-and-roles.sh when the
-- postgres volume is first created; never run directly.
-- Creates the databases and the login roles from docs/architecture.md 3.12. Passwords arrive
-- as psql variables and are inserted with :'name', which quotes them as SQL literals (D-065).
-- Grants, policies and tables come from the migrations, never from this file.
-- None of these roles is a superuser or has BYPASSRLS. No role gets CREATEDB.
--   machinecare         development database
--   machinecare_test    database tests only (the test guard refuses any other name)
--   machinecare_shadow  Prisma's shadow database for migration diffs; local and CI only

CREATE ROLE mc_owner    LOGIN PASSWORD :'owner_password'    NOSUPERUSER NOBYPASSRLS;
CREATE ROLE mc_app      LOGIN PASSWORD :'app_password'      NOSUPERUSER NOBYPASSRLS;
CREATE ROLE mc_auth     LOGIN PASSWORD :'auth_password'     NOSUPERUSER NOBYPASSRLS;
CREATE ROLE mc_platform LOGIN PASSWORD :'platform_password' NOSUPERUSER NOBYPASSRLS;
CREATE ROLE mc_dispatch LOGIN PASSWORD :'dispatch_password' NOSUPERUSER NOBYPASSRLS;
CREATE ROLE mc_lookup   NOLOGIN                             NOSUPERUSER NOBYPASSRLS;

-- mc_owner may hand function ownership to mc_lookup (migrations), without inheriting its rights.
GRANT mc_lookup TO mc_owner WITH INHERIT FALSE, SET TRUE;

CREATE DATABASE machinecare OWNER mc_owner;
REVOKE ALL ON DATABASE machinecare FROM PUBLIC;
GRANT CONNECT ON DATABASE machinecare TO mc_app, mc_auth, mc_platform, mc_dispatch;

CREATE DATABASE machinecare_test OWNER mc_owner;
REVOKE ALL ON DATABASE machinecare_test FROM PUBLIC;
GRANT CONNECT ON DATABASE machinecare_test TO mc_app, mc_auth, mc_platform, mc_dispatch;

-- Only mc_owner connects to the shadow database.
CREATE DATABASE machinecare_shadow OWNER mc_owner;
REVOKE ALL ON DATABASE machinecare_shadow FROM PUBLIC;
