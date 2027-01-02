#!/bin/sh
set -eu
umask 077
# Compose file-backed secrets are bind mounts; do not rely on UID/GID remapping.
# Only this isolated initializer sees source files. The packaged Worker sees its own
# read-only projection; no API/Web/database service mounts this volume.
for file in project_installation project_admin project_key project_org_id; do
  test -s "/run/secrets/$file"
done
chown 65532:65532 /projected
chmod 0500 /projected
for file in project_installation project_admin project_key project_org_id; do
  install -m 0400 -o 65532 -g 65532 "/run/secrets/$file" "/projected/$file.new"
  mv -f "/projected/$file.new" "/projected/$file"
done
if test -d /reader; then
 chown 65532:65532 /reader
 chmod 0700 /reader
fi
