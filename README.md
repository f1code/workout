# Workout

Needs Node 26 (`.node-version`).

```bash
npm ci
npm test
npm run harness # simulated cycles only; npm test includes them
npm run typecheck
npm run build   # writes dist/
npm run check   # typecheck, test, schema load, build; gates review and merge
npm start       # serves dist/ on PORT, default 8080
```

Image:

```bash
docker build -t workout .
docker run --rm -p 8080:8080 workout
```

A push to `main` tests, builds and deploys (`.github/workflows/deploy.yml`).

Backups: root cron on the VPS runs `ops/backup-db.sh` every 6 h; log in `/var/log/workout-backup.log`. After an edit, install it:

```bash
ssh debian@workout.f1code.com 'sudo tee /opt/workout/scripts/backup-db.sh >/dev/null' < ops/backup-db.sh
```

`ops/main.tf` holds the bucket and its key. State is local to the owner's machine and holds the secret. The VPS reads the key from `/opt/workout/aws-credentials`.

Each upload pings healthchecks.io, which alerts after 13 h without one. The ping URL is in `/opt/workout/healthcheck-url` on the VPS.

Product: `docs/2026-12-23-workout-app-prd.md`. Decisions: `docs/adr/`. Vocabulary: `CONTEXT.md`. Look and wording: `docs/style-guide.md`.
