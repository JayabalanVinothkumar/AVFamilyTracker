#!/usr/bin/env bash
# Proves that a backup can be restored, without touching the live data: loads it
# into a temporary database, counts the rows, then deletes that database.
# Usage: scripts/test-restore.sh [file]   (default: the newest backup)
. "$(dirname "$0")/lib.sh"
need_env
file="${1:-$(find "$BACKUP_DIR" -maxdepth 1 -name 'openfamily-*.dump' -printf '%T@ %p\n' | sort -rn | head -n 1 | cut -d' ' -f2-)}"
[ -f "$file" ] || die "No backup found. Run scripts/backup.sh first."
test_db="${DB}_restoretest"
trap 'psql_admin -q -c "DROP DATABASE IF EXISTS $test_db WITH (FORCE)" >/dev/null 2>&1 || true' EXIT
say "Testing $file"
load_dump "$file" "$test_db"
count() { dc exec -T postgres psql -X -At -v ON_ERROR_STOP=1 -U openfamily -d "$1" -c "SELECT count(*) FROM $2"; }
printf '%-18s %8s %8s\n' table backup now
for table in users family_members tasks appointments shopping_items budget_entries recipes; do
    printf '%-18s %8s %8s\n' "$table" "$(count "$test_db" "$table")" "$(count "$DB" "$table")"
done
[ "$(count "$test_db" users)" -gt 0 ] || die "The backup holds no account."
say "OK: the backup restores. (The two columns differ only by what changed since.)"
