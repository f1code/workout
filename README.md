# Workout

Needs Node 26 (`.node-version`).

```bash
npm ci
npm test
npm run harness # simulated cycles only; npm test includes them
npm run typecheck
npm run build   # writes dist/
npm run check   # typecheck, test, schema load, build; gates review and merge
npm start       # serves dist/ and /api on PORT, default 8080
```

Settings, both optional outside the image: `DB` (SQLite file, default `workout.db`) and `ORIGIN` (the URL users open, default `http://localhost:8080`). Passkeys are bound to the hostname of `ORIGIN`.

Accounts: the app has no sign-up. The script creates the account when the name is new and prints a one-time enrollment link, valid 24 h. A passkey registered through the link replaces the account's old one and signs its devices out: run the script again for a user who lost theirs.

```bash
node server/enroll.ts <name>   # link for <name>
node server/enroll.ts          # accounts: name, created, passkey, last use
ssh dokku@workout.f1code.com run workout node server/enroll.ts <name>   # production
```

Write a profile from the user's own words: equipment with weights, age, experience, limitations. Needs a signed-in Claude Code. When the text leaves out age, experience or weights, the command prints questions and writes no file: rerun with the answers added. Check the list and the printed assumptions, correct the file by hand; the command never overwrites it.

```bash
node server/profile.ts "<text>" [--out profile.json]
```

Generate a cycle: needs a signed-in Claude Code. The input is a JSON file with `profile` and optional `library`, or a cycle file. Model answers, rejected ones too, stay in `.cache/llm/`: delete it to get a new cycle for the same input. `--out` must differ from the input file.

```bash
node server/generate.ts <input.json> "<goal>" [--minutes 135] [--out cycle.json]
```

Add exercises to the active cycle: needs a signed-in Claude Code.

1. Settings, "Export data": move the file to the laptop.
2. Run the command. State equipment you bought, with its weights in kg. It adds up to 5 exercises and prints each one, and says what it left out and why. It never overwrites a file.
3. Review the printout. To reject an exercise, delete its `exercise:` and `prescription:` docs, first in the file, or delete the file, reword and run again.
4. Settings, "Import backup": pick the new file. The app adds what is new or later than its own copy; sync takes it to your other devices.

```bash
node server/request.ts <backup.json> "<request>" [--out backup-with-additions.json]
```

Dev server with sign-in: Vite proxies `/api` to port 8080. Chromium: Safari may refuse the `Secure` cookie over http.

```bash
npm run build && ORIGIN=http://localhost:5173 npm start   # one shell
npx vite                                                  # another
```

Image:

```bash
docker build -t workout .
# ORIGIN: the image defaults to production. Without a volume on /data the accounts go with the container.
docker run --rm -p 8080:8080 -e ORIGIN=http://localhost:8080 workout
```

A push to `main` tests, builds and deploys (`.github/workflows/deploy.yml`).

Backups: root cron on the VPS runs `ops/backup-db.sh` every 6 h; log in `/var/log/workout-backup.log`. After an edit, install it:

```bash
ssh debian@workout.f1code.com 'sudo tee /opt/workout/scripts/backup-db.sh >/dev/null' < ops/backup-db.sh
```

`ops/main.tf` holds the bucket and its key. State is local to the owner's machine and holds the secret. The VPS reads the key from `/opt/workout/aws-credentials`.

Each upload pings healthchecks.io, which alerts after 13 h without one. The ping URL is in `/opt/workout/healthcheck-url` on the VPS.

Product: `docs/2026-12-23-workout-app-prd.md`. Decisions: `docs/adr/`. Vocabulary: `CONTEXT.md`. Look and wording: `docs/style-guide.md`.
