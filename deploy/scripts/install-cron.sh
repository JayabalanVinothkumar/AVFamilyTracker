#!/usr/bin/env bash
# Runs the backup every night at 03:15 (server time). Safe to run twice.
. "$(dirname "$0")/lib.sh"
mkdir -p "$BACKUP_DIR"
line="15 3 * * * OPENFAMILY_BACKUP_DIR='$BACKUP_DIR' '$DEPLOY_DIR/scripts/backup.sh' nightly >> '$BACKUP_DIR/backup.log' 2>&1 # openfamily-backup"
{ crontab -l 2>/dev/null | grep -v '# openfamily-backup$' || true; printf '%s\n' "$line"; } | crontab -
say "Nightly backup set:"
crontab -l | grep '# openfamily-backup$'
