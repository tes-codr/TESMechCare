# PostgreSQL 18 with pgBackRest (M2-13, architecture 9, D-074 4): continuous WAL archiving and
# full or differential backups into /var/lib/pgbackrest (a host folder; a second copy goes off
# the server, see deploy/backup/). Debian-based, because pgBackRest comes from the PostgreSQL
# apt repository the official image already uses.
FROM postgres:18.7-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends pgbackrest \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /var/log/pgbackrest /var/spool/pgbackrest \
 && chown -R postgres:postgres /var/log/pgbackrest /var/spool/pgbackrest
COPY pgbackrest.conf /etc/pgbackrest/pgbackrest.conf
# The repository passphrase is written here at each start, from the secrets (entrypoint.sh).
RUN mkdir -p /etc/pgbackrest/conf.d
COPY --chmod=0755 entrypoint.sh /usr/local/bin/machinecare-entrypoint.sh
COPY postgresql.server.conf /etc/postgresql/postgresql.server.conf
# First start only (an empty data volume): the roles and the database (architecture 9.1).
COPY init/ /docker-entrypoint-initdb.d/
COPY roles-server.sql /docker-machinecare/roles-server.sql
ENTRYPOINT ["/usr/local/bin/machinecare-entrypoint.sh"]
CMD ["postgres", "-c", "config_file=/etc/postgresql/postgresql.server.conf"]
