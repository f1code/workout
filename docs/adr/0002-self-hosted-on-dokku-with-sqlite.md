# Self-hosted on GradeBee's Dokku VPS with SQLite

**Status:** accepted (2026-12-25)

The owner already runs a Dokku VPS for GradeBee and prefers it to a managed backend. Workout deploys there as a second app at `workout.f1code.com`: one Docker image, SQLite on a mounted volume, GitHub Actions → GHCR → `dokku git:from-image`, backups to its own Scaleway project, bucket and write-only key (`ops/main.tf`). Auth is passkey + session cookie with accounts made by hand; no auth provider. Passkey replaced password on 2026-12-26: nothing to type on the phone, and it works on iPhone and Android alike.

## Considered Options

- **Supabase** (auth, one table with row security, one function): the earlier proposal.
- **Cloudflare Worker + D1.**
- **Caddy + systemd on a bare VPS.** Dokku already runs and carries TLS, deploys and backups.

## Consequences

- No row security: every query filters on `user_id` in code.
- Workout shares memory and downtime with GradeBee.
