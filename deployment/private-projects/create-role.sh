#!/bin/sh
set -eu
# First boot of this dedicated provider cluster only. The application is not the bootstrap superuser.
export FORGE_APP_PASSWORD="$(cat /run/project-db-credentials/project_pg_app)"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<'DB'
\getenv app_password FORGE_APP_PASSWORD
CREATE ROLE nolia_forge LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'app_password';
CREATE DATABASE nolia_forge OWNER nolia_forge;
REVOKE ALL ON DATABASE postgres FROM PUBLIC;
REVOKE ALL ON DATABASE nolia_forge FROM PUBLIC;
GRANT CONNECT ON DATABASE nolia_forge TO nolia_forge;
DB
unset FORGE_APP_PASSWORD
