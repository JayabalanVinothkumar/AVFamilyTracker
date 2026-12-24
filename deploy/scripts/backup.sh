#!/usr/bin/env bash
# Saves the database to a dated file, plus a copy of .env.
# Usage: scripts/backup.sh [nightly|manual|before-update|before-restore]
# Keeps the last 14 nightly files, and the last 5 of each other kind.
. "$(dirname "$0")/lib.sh"
need_env
kind="${1:-manual}"
case "$kind" in
    nightly) keep=14 ;;
    manual|before-update|before-restore) keep=5 ;;
    *) die "Unknown kind of backup: $kind" ;;
esac

umask 077
mkdir -p "$BACKUP_DIR"
file="$BACKUP_DIR/openfamily-$kind-$(date +%Y-%m-%d_%H%M%S).dump"
trap 'rm -f "$file.part"' EXIT
dc exec -T postgres pg_dump -Fc -U openfamily -d "$DB" > "$file.part"
# A readable table of contents means the file is a whole, valid dump.
dc exec -T postgres pg_restore --list < "$file.part" | grep 'TABLE DATA public users' >/dev/null \
    || die "The backup is not readable. Older backups were kept."
mv "$file.part" "$file"
# Without the same JWT_SECRET, saved integration passwords cannot be read back.
cp "$ENV_FILE" "$BACKUP_DIR/openfamily-secrets.env"

# Newest first (the date is in the name), then delete what is past the limit.
find "$BACKUP_DIR" -maxdepth 1 -name "openfamily-$kind-*.dump" | sort -r | tail -n +$((keep + 1)) | xargs -r rm -f --
say "$(date '+%F %T') backup saved: $file ($(du -h "$file" | cut -f1))"
