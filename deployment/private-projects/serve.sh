#!/bin/sh
set -eu
umask 077
export USER=git HOME=/data/git
install -d -o git -g git -m 700 /data/forge /data/forge/conf /data/git
if [ -f /data/forge/conf/app.ini ]; then
  cmp -s /run/secrets/project_installation /data/forge/conf/installation || { echo "Private project installation mismatch" >&2; exit 1; }
else
  [ ! -e /data/forge/conf/installation ] || { echo "Incomplete private project installation" >&2; exit 1; }
  cp /run/secrets/project_installation /data/forge/conf/installation
  cat >/data/forge/conf/app.ini.new <<SETTINGS
APP_NAME = Nolia private project storage
RUN_USER = git
RUN_MODE = prod
WORK_PATH = /data/forge
[server]
APP_DATA_PATH = /data/forge/data
ROOT_URL = http://project-forge:3000/
DOMAIN = project-forge
HTTP_PORT = 3000
OFFLINE_MODE = true
DISABLE_SSH = true
START_SSH_SERVER = false
LFS_START_SERVER = false
[database]
DB_TYPE = postgres
HOST = project-forge-db:5432
NAME = nolia_forge
USER = nolia_forge
PASSWD = $(cat /run/secrets/project_pg_app)
SSL_MODE = disable
[security]
INSTALL_LOCK = true
SECRET_KEY = $(cat /run/secrets/project_forge_secret)
INTERNAL_TOKEN = $(cat /run/secrets/project_forge_internal)
[service]
DISABLE_REGISTRATION = true
REQUIRE_SIGNIN_VIEW = true
NO_REPLY_ADDRESS = projects.invalid
[repository]
FORCE_PRIVATE = true
DEFAULT_PRIVATE = private
DEFAULT_BRANCH = main
DISABLE_HTTP_GIT = true
[openid]
ENABLE_OPENID_SIGNIN = false
ENABLE_OPENID_SIGNUP = false
[actions]
ENABLED = false
[federation]
ENABLED = false
[mirror]
ENABLED = false
[picture]
DISABLE_GRAVATAR = true
ENABLE_FEDERATED_AVATAR = false
[mailer]
ENABLED = false
[log]
MODE = console
LEVEL = Warn
ENABLE_ACCESS_LOG = false
SETTINGS
  chown git:git /data/forge/conf/app.ini.new /data/forge/conf/installation
  mv /data/forge/conf/app.ini.new /data/forge/conf/app.ini
fi
# Launch only the unmodified Forgejo web binary, not the image's SSH supervisor.
exec su-exec git /usr/local/bin/forgejo --work-path /data/forge --config /data/forge/conf/app.ini web
