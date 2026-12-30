# Working in this repository

Read `docs/design.md` first. Then make the change, and run `pnpm check` until it passes. It is what CI runs, and it
decides whether a change is done. Nobody reads every change, so what it does not check has to be right by itself.

## Where things go

| What you change | Where |
| --- | --- |
| What the server and the projects say to each other | `packages/client/src/contracts.ts`, then `packages/core/src/api.ts` |
| What the CLI and scripts ask of the server | `OperatorApi` in `contracts.ts`, then `packages/core/src/operator.ts` |
| A rule about people, organizations, projects or agents | one file for each in `packages/core/src/directory/` |
| Which products somebody may use in Kit | `packages/core/src/directory/products.ts` |
| Whom a token speaks for | `packages/core/src/directory/agents.ts` |
| A page of the portal | `packages/core/src/portal/`, one file for each page |
| Signing in and consent | `packages/core/src/auth/` |
| A table or column | a new step at the end of `packages/core/src/db/schema.ts` |
| What a cloud supplies | `packages/core/src/ports.ts`, then `targets/` |
| What a product imports | `packages/client/src/` |
| A test of behavior | `packages/core/test/`, over HTTP with `support.ts` |
| A test of what must hold on every database | `packages/core/test/conformance.ts` |

## Rules

| Rule | Enforced by |
| --- | --- |
| `packages/core` and `packages/client` use web APIs only: no `node:` imports, `Buffer` or `process` | lint |
| `packages/client` has no dependencies | `packages/client/test/package.test.ts` |
| Import files with their `.ts` extension. No import cycles, floating promises or `any` | lint |
| SQL runs unchanged on SQLite and Postgres. Only `?` parameters, at most 100 for each statement | `conformance.ts`, on both in CI |
| A new field of an operation is refused until its schema has it | zod in `api.ts` and `operator.ts` |
| What agents did is stored without anything that somebody wrote | `Action` in `api.ts` |
| Every activity has a sentence on the page | the type of `sentence()` |
| At most 500 lines in a file. Longer ones only shrink | `scripts/standard.mjs`, `standard.json` |

## Judgment

Nothing fails when you skip these, so read them.

- Behaviour belongs in `packages/core`. If a fix is only needed on one database, the port is leaking.
- A server and its projects are upgraded apart. A new field of the API is optional for the reader.
- What servers have stored keeps working. Append a migration step, never edit one that was released.
- Decide inside the transaction. A check before it is only there to give a good reason.
- What changes an organization and its activity entry (`logged`) go in the same batch.
- Principals are never reused, and nothing resolves an email address to a stranger's account.
- Expected failures are `AccessError` with a message that says what to do next.
- Never log or store: tokens, secrets, passwords, or what somebody typed.
- Comments say why, not what. No dead code, no speculative options.
- Releases are plain numbers. All packages have the same one.

Commands: `pnpm check`, or its parts `pnpm standard`, `pnpm lint`, `pnpm typecheck` and `pnpm test`. `pnpm format`
fixes what it can, `pnpm dev` starts the server. After a change of SQL also run
`pnpm --filter @agent-access/node test:containers packages/core targets`, which needs Docker.
