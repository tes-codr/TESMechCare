-- The roles and the database on a server (staging, production): architecture 9.1, D-074.
-- Run once, by the PostgreSQL superuser, when the data volume is first created
-- (init/01-roles.sh). Passwords arrive as psql variables from the secrets files and are inserted
-- with :'name', which quotes them as SQL literals (D-065); they are never typed or logged.
-- Unlike docker/postgres/roles.sql there is no test or shadow database here, and no role is a
-- superuser, has BYPASSRLS or CREATEDB. Grants, policies and tables come from the migrations.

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
