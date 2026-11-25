#!/usr/bin/env bash
# Daily PostgreSQL backup. Usage: bash scripts/backup-db.sh
# Reads DB_* settings from .env, writes gzipped dumps to backups/ and keeps 14 days.
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

if ! command -v pg_dump >/dev/null 2>&1; then
  echo "pg_dump not found. Install the PostgreSQL client tools." >&2
  exit 1
fi

: "${DB_NAME:?DB_NAME is not set}"
: "${DB_USER:?DB_USER is not set}"

export PGHOST="${DB_HOST:-localhost}"
export PGPORT="${DB_PORT:-5432}"
export PGDATABASE="$DB_NAME"
export PGUSER="$DB_USER"
export PGPASSWORD="${DB_PASSWORD:-}"

mkdir -p backups
stamp="$(date +%Y%m%d-%H%M%S)"
out="backups/${DB_NAME}-${stamp}.sql.gz"
tmp="${out}.tmp"

pg_dump --no-owner --no-privileges | gzip -9 > "$tmp"
mv "$tmp" "$out"

# Remove dumps older than 14 days; keep at least the one just written.
find backups -name "${DB_NAME}-*.sql.gz" -type f -mtime +14 -delete 2>/dev/null || true

echo "Backup written: $out"
