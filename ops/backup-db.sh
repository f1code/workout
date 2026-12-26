#!/bin/bash
# Root cron on the VPS runs /opt/workout/scripts/backup-db.sh, a copy of this file.
set -euo pipefail

# Not /root/.aws: GradeBee's playbook overwrites the credentials file there.
export AWS_SHARED_CREDENTIALS_FILE=/opt/workout/aws-credentials
export AWS_CONFIG_FILE=/dev/null
export AWS_DEFAULT_REGION=fr-par
export AWS_ENDPOINT_URL=https://s3.fr-par.scw.cloud

DB=/data/workout/workout.db
STAMP=$(date -u +%Y%m%dT%H%M%Sz)
DEST="s3://f1code-workout-backups/workout/db/$STAMP.db"

if [ ! -f "$DB" ]; then
  echo "[$STAMP] No $DB, nothing to back up"
  exit 0
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

sqlite3 "$DB" ".backup '$TMP/workout.db'"
aws s3 cp "$TMP/workout.db" "$DEST" --only-show-errors
echo "[$STAMP] Uploaded $DEST"

# healthchecks.io alerts when pings stop: the bucket expires every backup after 30 days.
curl -fsS -m 10 --retry 5 -o /dev/null "$(cat /opt/workout/healthcheck-url)" || echo "[$STAMP] Ping failed"

# Bounds WAL growth. A busy reader can block it; the backup is already safe.
sqlite3 "$DB" "PRAGMA wal_checkpoint(TRUNCATE);" >/dev/null || echo "[$STAMP] WAL checkpoint failed"
