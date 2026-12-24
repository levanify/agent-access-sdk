# Working in this repository

Read `docs/design.md` first. `packages/client/src/contracts.ts` is the source of truth for what the
server and the projects say to each other, `packages/core/src/ports.ts` for what a cloud supplies.

- Behaviour belongs in `packages/core`. If a fix is only needed on one database, the port is leaking.
- SQL must run unchanged on SQLite and Postgres. Only `?` parameters, at most 100 per statement.
- `packages/core` and `packages/client` use web APIs only: no `node:` imports, `Buffer` or `process`.
- `packages/client` has no dependencies.
- A server and its projects are upgraded apart. A new field of the API is optional for the reader.
- What servers have stored keeps working. Append a migration step, never edit one. (Until the first
  release there is one step, and it may change.)
- Decide inside the transaction. A check before it is only there to give a good reason.
- What changes an organization and its activity entry (`logged`) go in the same batch.
- Principals are never reused, and nothing resolves an email address to a stranger's account.
- Expected failures are `AccessError` with a message that says what to do next.
- Never log or store: tokens, secrets, passwords, or what somebody typed.
- Comments say why, not what. No dead code, no speculative options.
- Tests check behaviour over HTTP (`packages/core/test/support.ts`), not private functions.
- What must hold on every database goes in `packages/core/test/conformance.ts`.
- Import files with their `.ts` extension.

Commands: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm format`, `pnpm dev`. `pnpm check` runs the
first three. `pnpm --filter @agent-access/node test:containers` also tests Postgres.
