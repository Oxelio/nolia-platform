#!/bin/sh
set -eu
umask 077
# The official image's first-start scripts run as postgres, not the installer UID.
# Root copies only this service's two declared inputs into its private ephemeral mount.
chown postgres:postgres /run/project-db-credentials
chmod 0700 /run/project-db-credentials
install -m 0400 -o postgres -g postgres /run/secrets/project_pg_admin /run/project-db-credentials/project_pg_admin
if [ -e /run/secrets/project_pg_app ]; then
  install -m 0400 -o postgres -g postgres /run/secrets/project_pg_app /run/project-db-credentials/project_pg_app
fi
# Do not change directory-creation semantics of the official PostgreSQL entrypoint.
umask 022
exec /usr/local/bin/docker-entrypoint.sh postgres "$@"