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

Product: `docs/2026-12-23-workout-app-prd.md`. Decisions: `docs/adr/`. Vocabulary: `CONTEXT.md`. Look and wording: `docs/style-guide.md`.
