# Server runs the browser's TypeScript `core/` on Node

**Status:** accepted (2026-12-25)

Picker, schema, lint, progression and prompt builder run in the browser offline, so they are TypeScript. The server needs lint and the prompt builder too (P6, P9). The server runs Node 26 and imports `core/` unbuilt: browser, harness and server share one copy.

## Considered Options

- **Go.** Single binary. Lint would need a Go port, and two copies drift, or an embedded JS engine (goja) with its own build step.
- **Bun.** `bun:sqlite` does not load under Vitest on Node: two test runners.
- **Deno.** Runs the same code. Third toolchain, nothing here needs it.

## Consequences

- `core/` uses erasable syntax only (`erasableSyntaxOnly`): no enums, no parameter properties, no `paths` aliases; imports carry `.ts`.
- `node:sqlite` is release candidate in Node 26; `better-sqlite3` is the fallback.
