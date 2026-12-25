#!/usr/bin/env bash
# Saves the database to a dated, compressed file, plus a copy of .env.
# Usage: scripts/backup.sh [nightly|manual|before-update|before-restore]
# Then cleans up: deletes every backup older than 30 days, and keeps at most 5
# of each kind other than nightly. If the backup fails, nothing is deleted.
. "$(dirname "$0")/lib.sh"
need_env
kind="${1:-manual}"
keep_days=30
keep_other=5
case "$kind" in
    nightly|manual|before-update|before-restore) ;;
    *) die "Unknown kind of backup: $kind" ;;
esac

umask 077
mkdir -p "$BACKUP_DIR"
file="$BACKUP_DIR/openfamily-$kind-$(date +%Y-%m-%d_%H%M%S).dump.gz"
trap 'rm -f "$file.part"' EXIT
dc exec -T postgres pg_dump -Fc -Z0 -U openfamily -d "$DB" | gzip -9 > "$file.part"
# A readable table of contents means the file is a whole, valid dump.
gzip -t "$file.part"
read_dump "$file.part" | dc exec -T postgres pg_restore --list | grep 'TABLE DATA public users' >/dev/null \
    || die "The backup is not readable. Older backups were kept."
mv "$file.part" "$file"
# Without the same JWT_SECRET, saved integration passwords cannot be read back.
cp "$ENV_FILE" "$BACKUP_DIR/openfamily-secrets.env"

# The date in the name counts, not the file's own date, which a copy can change.
oldest="$(date -d "$((keep_days - 1)) days ago" +%Y-%m-%d)"
deleted=0
while IFS= read -r old; do
    day="$(basename "$old" | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}' | head -n 1 || true)"
    if [ -n "$day" ] && [[ "$day" < "$oldest" ]]; then rm -f -- "$old"; deleted=$((deleted + 1)); fi
done < <(list_backups '*')
if [ "$kind" != nightly ]; then
    list_backups "$kind" | sort -r | tail -n +$((keep_other + 1)) | xargs -r rm -f --
fi
say "$(date '+%F %T') backup saved: $file ($(du -h "$file" | cut -f1)), $deleted older than $keep_days days deleted"
