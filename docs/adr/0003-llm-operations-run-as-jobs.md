# LLM operations run as jobs outside the request

**Status:** accepted (2026-12-25)

Generation outlasts Dokku nginx's 60 s `proxy-read-timeout`, and P3 lets the user leave the screen. POST returns a job id; the server runs the model call, lint and retries; the client polls. Pending proposals live in a `jobs` table outside `docs`: sync never carries them, and a rejected proposal leaves nothing (P8).

## Considered Options

- **Raise `proxy-read-timeout`.** The call still dies with the tab (GradeBee task 200).
- **Proposal as a synced doc.** A rejected one would need cleanup on every device.

## Consequences

- A deploy restarts the container and kills a running job; the user retries.
