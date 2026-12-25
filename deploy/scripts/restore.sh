#!/usr/bin/env bash
# Replaces ALL current data with a backup. Asks first, and saves the current
# data before. Usage: scripts/restore.sh file.dump.gz
. "$(dirname "$0")/lib.sh"
need_env
file="${1:-}"
[ -f "$file" ] || die "Usage: scripts/restore.sh file.dump.gz   (files are in $BACKUP_DIR)"
say "This replaces everything in OpenFamily with: $file"
read -r -p "Type RESTORE to go on: " answer
[ "$answer" = RESTORE ] || die "Nothing was changed."
# Copied first, so that making room for the new backup cannot delete it.
umask 077
copy="$(mktemp)"; trap 'rm -f "$copy"' EXIT
cp "$file" "$copy"
"$DEPLOY_DIR/scripts/backup.sh" before-restore
swap_in_dump "$copy" || die "The backup could not be loaded. Your data was not changed."
start_and_wait
healthy || die "Restored, but the app does not answer. Look at: docker logs openfamily-server"
psql_admin -q -c "DROP DATABASE IF EXISTS ${DB}_replaced WITH (FORCE)"
say "Restored. Everyone may need to sign in again."
