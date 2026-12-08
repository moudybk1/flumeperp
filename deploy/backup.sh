#!/usr/bin/env bash
# Snapshot the terminal's SQLite databases, gzip them, keep KEEP_DAYS days.
# Run as flume from cron (deploy/README.md). REMOTE, an rclone remote, copies them off the server:
# a backup on the same disk is lost with the VPS.
set -euo pipefail
cd / # find fails in a working directory flume cannot read (sudo from /root)

DATA=${DATA:-/var/lib/flume}
OUT=${OUT:-/var/backups/flume}
KEEP_DAYS=${KEEP_DAYS:-14}
stamp=$(date -u +%Y%m%dT%H%MZ)

mkdir -p "$OUT"
for db in "$DATA"/flume-*.sqlite; do
  [ -e "$db" ] || continue
  dst="$OUT/$(basename "$db" .sqlite)-$stamp.sqlite"
  sqlite3 "$db" ".backup '$dst'" # consistent while the server writes; cp of a WAL database is not
  gzip -f "$dst"
done
find "$OUT" -name 'flume-*.sqlite.gz' -mtime +"$KEEP_DAYS" -delete

if [ -n "${REMOTE:-}" ]; then rclone copy "$OUT" "$REMOTE"; fi
