## Agent skills

### Issue tracker

Local `kanban-md` board in `kanban/` at the project root, beside this repo. See `docs/agents/issue-tracker.md`.

### Triage labels

Five default labels, applied as kanban tags. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context. See `docs/agents/domain.md`.

## Check commands

Run `fnm exec -- npm ci` first in a new worktree or when `package-lock.json` changes. `.config/wt.toml` runs `npm ci` and this command before merge.
`check` mirrors the steps in `.github/workflows/test.yml`, minus the server start: change both together.

```bash
fnm exec -- npm run check
```
