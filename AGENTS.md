# Working in this repository

Read `docs/design.md` first. Then make the change, and run `pnpm check` until it passes. It is what CI runs, and it
decides whether a change is done. Nobody reads every change, so what it does not check has to be right by itself.

## Where things go

<!-- map: made from standard.json by `node scripts/standard.mjs --write` -->

| Path | Kind | Holds |
| --- | --- | --- |
| `packages/client/src/api.ts` | data | what the server and the projects say to each other |
| `packages/client/src/types.ts` | data | what a project gives and gets, as promises |
| `packages/client/src/roles.ts` | rules | what shares let somebody do, and the trace of a call |
| `packages/client/src/effect/` | services | the package itself: the connection, signing in, agents, sharing, the recorder |
| `packages/client/src/effect/errors.ts` | data | what can go wrong and is expected |
| `packages/client/src/effect/schemas.ts` | data | what an answer of Agent Access has to be |
| `packages/client/src/effect/settings.ts` | settings | which kind of people the environment chooses |
| `packages/client/src/effect/index.ts` | index | the entry for programs on Effect |
| `packages/client/src/effect/testing.ts` | tests | people that a test makes up |
| `packages/client/src/promises.ts` | runtime | every function with a promise |
| `packages/client/src/testing.ts` | tests | the made-up people, with promises |
| `packages/client/src/share-element.ts` | pages | `<agent-share>`, without dependencies |
| `packages/client/src/share-words.ts` | pages | what it says, in each language |
| `packages/client/src/contracts.ts` | index | `api.ts` and the class of its errors |
| `packages/client/src/access.ts` | index | the connection |
| `packages/client/src/actions.ts` | index | the recorder |
| `packages/client/src/agents.ts` | index | the door for agents |
| `packages/client/src/index.ts` | index | the entry with promises |
| `packages/core/src/promises.ts` | runtime | every function with a promise, and what the host supplies as services |
| `packages/core/src/index.ts` | index | the entry |
| `packages/core/src/effect.ts` | index | the entry for hosts on Effect |
| `packages/core/src/ids.ts` | index | for tests: what is kept of a token |
| `packages/core/src/db/sql.ts` | index | for drivers and tests: SQL and its errors |
| `packages/core/src/auth/server.ts` | index | for tests: the better-auth servers |
| `packages/core/src/config.ts` | rules | what the environment says, checked |
| `packages/core/src/ports.ts` | data | what a host supplies and what is configured |
| `packages/core/src/host.ts` | data | the same as services, and the two clocks |
| `packages/core/src/errors.ts` | data | what can go wrong and is expected |
| `packages/core/src/inputs.ts` | data | what both APIs take |
| `packages/core/src/currency.ts` | rules | how money is counted, and the name of a pack |
| `packages/core/src/network.ts` | rules | whom a request is counted against, and which host is this computer |
| `packages/core/src/stored.ts` | rules | our own JSON in the database |
| `packages/core/src/tokens.ts` | services | ids, tokens and what is kept of them |
| `packages/core/src/times.ts` | rules | times as the database keeps them |
| `packages/core/src/mail.ts` | services | the letters that this server sends |
| `packages/core/src/stripe.ts` | services | asking Stripe, and checking its signature |
| `packages/core/src/payments.ts` | actions | buying credits with Stripe |
| `packages/core/src/places.ts` | actions | addresses for programs that are neither projects nor agents |
| `packages/core/src/api.ts` | actions | what projects ask, by name |
| `packages/core/src/operator.ts` | actions | what the operator does with a program, by name |
| `packages/core/src/access.ts` | edge | which part answers a request |
| `packages/core/src/db/` | services | asking the database, and bringing it up to date |
| `packages/core/src/db/statement.ts` | rules | SQL with its values |
| `packages/core/src/db/schema.ts` | data | every step of the schema |
| `packages/core/src/directory/` | services | people, organizations, projects, agents, credits, and who may do what |
| `packages/core/src/directory/types.ts` | data | what the directory knows |
| `packages/core/src/directory/rules.ts` | rules | what follows from that |
| `packages/core/src/http/` | data | answers that every route shares |
| `packages/core/src/http/body.ts` | services | reading a body that nobody vouches for |
| `packages/core/src/http/form.ts` | actions | reading a form, which has to come from our own pages |
| `packages/core/src/http/answer.ts` | actions | JSON in, and JSON or a refusal out |
| `packages/core/src/http/page.tsx` | edge | a page as a response, with its headers |
| `packages/core/src/auth/` | actions | signing in, invitations, letting apps in, tokens |
| `packages/core/src/auth/index.ts` | edge | the addresses for signing in |
| `packages/core/src/auth/replies.ts` | data | what signing in answers |
| `packages/core/src/auth/pages.tsx` | views | the pages for it |
| `packages/core/src/auth/choices.tsx` | views | the parts of a form that say for whom an app works |
| `packages/core/src/auth/better.ts` | services | better-auth, set up three times |
| `packages/core/src/auth/adapter.ts` | services | better-auth on our database |
| `packages/core/src/auth/clients.ts` | services | what apps say about themselves |
| `packages/core/src/auth/servers.ts` | services | asking better-auth, and who is signed in |
| `packages/core/src/portal/` | edge | the pages for people, and what their buttons do |
| `packages/core/src/portal/shown.ts` | data | a page before it is drawn |
| `packages/core/src/portal/work/` | actions | what each page needs, and what each button does |
| `packages/core/src/portal/views/` | views | how each page looks |
| `packages/core/test/` | tests | the tests of the server, on every database |
| `packages/cli/src/main.ts` | start | `agent-access`: reads what was typed |
| `packages/cli/src/promises.ts` | runtime | every function for programs without Effect |
| `packages/cli/src/index.ts` | index | what programs use to connect products |
| `packages/cli/src/environment.ts` | settings | the environment, and whether somebody is there to ask |
| `packages/cli/src/work/` | actions | what each command does |
| `packages/cli/src/parts/` | services | the operator over HTTP, files of settings, questions |
| `packages/cli/src/commands.ts` | data | the commands, and what each takes |
| `packages/cli/src/types.ts` | data | the shapes that programs and commands share |
| `packages/cli/src/errors.ts` | data | what can go wrong in the command line |
| `packages/cli/src/products.ts` | rules | the products of Agent Kit |
| `packages/cli/src/arguments.ts` | rules | the help and the arguments |
| `packages/cli/src/address.ts` | rules | where the owner key may go |
| `packages/cli/src/env.ts` | rules | the text of a file of settings |
| `packages/cli/src/projects.ts` | rules | which project is meant |
| `packages/cli/src/wanted.ts` | rules | the project that arguments describe |
| `packages/cli/test/` | tests | the tests of the command line and of both packages |
| `targets/node/src/main.ts` | start | starts the server, and stops it when it is told to |
| `targets/node/src/promises.ts` | runtime | every function with a promise, and the server put together |
| `targets/node/src/environment.ts` | settings | the environment of the process |
| `targets/node/src/errors.ts` | data | what can go wrong on this computer |
| `targets/node/src/parts/` | services | the database, mail, outbound requests, HTTP and settings on Node |
| `targets/node/src/parts/dialect.ts` | rules | our SQL as Postgres takes it |
| `targets/node/src/parts/addresses.ts` | services | which addresses are on the internet |
| `targets/node/src/http.ts` | index | the HTTP server |
| `targets/node/src/server.ts` | index | the whole server |
| `targets/node/src/settings.ts` | index | what the server is told |
| `targets/node/src/mail.ts` | index | mail through any SMTP server |
| `targets/node/src/outbound.ts` | index | requests to the internet |
| `targets/node/src/postgres.ts` | index | Postgres as the database |
| `targets/node/src/sqlite.ts` | index | SQLite as the database |
| `targets/node/test/` | tests | the tests of the server on Node |
| `examples/` | script | a project with everything in it |
| `scripts/` | script | the standard and the benchmark |

| Kind | What it is | May import |
| --- | --- | --- |
| data | schemas, IDs and errors | data |
| rules | product logic and calculations, as plain functions | rules, data |
| services | rights, transactions, jobs and calls to other systems | services, rules, data, settings |
| settings | what the program is told from outside, read once with Config | settings, data |
| index | what a package shows to others: only export lines | what it shows |
| tests | tests, and what only they use | everything |
| runtime | the one bridge between promises and Effect, and the public functions with promises | everything |
| pages | what runs in a browser | pages, client, rules, data |
| actions | one definition for each thing that an agent or a program can do | actions, services, rules, data |
| edge | MCP, HTTP and commands: takes a call and gives it to an action | edge, actions, data, settings, views, client |
| views | pages that the server draws | views, rules, data |
| start | starts the program and puts all services together | everything |
| script | tools for the people and agents who work here | everything |

<!-- /map -->

| What you change | Where |
| --- | --- |
| What the server and the projects say to each other | `packages/client/src/api.ts` and `packages/client/src/effect/schemas.ts`, then `packages/core/src/inputs.ts` and `api.ts` |
| What the CLI and scripts ask of the server | `OperatorApi` in `packages/client/src/api.ts`, then `packages/core/src/inputs.ts` and `operator.ts` |
| A rule about people, organizations, projects or agents | one file for each in `packages/core/src/directory/` |
| Which products somebody may use in Kit | `packages/core/src/directory/products.ts` |
| Whom a token speaks for | `packages/core/src/directory/agents.ts` |
| A page of the portal | what a button does in `packages/core/src/portal/work/`, what people see in `portal/views/` |
| Signing in and consent | `packages/core/src/auth/`. Only `better.ts` and `servers.ts` know the library that signs people in |
| A table or column | a new step at the end of `packages/core/src/db/schema.ts` |
| What a cloud supplies | `packages/core/src/ports.ts`, then `targets/`. Ports give promises, so that a host needs no Effect |
| A command | its line in `packages/cli/src/commands.ts`, then `packages/cli/src/work/` |
| A setting of the server | `packages/core/src/config.ts`, or `targets/node/src/parts/settings.ts` for Node alone |
| What a product imports | `packages/client/src/effect/`, then `promises.ts` for those without Effect |
| An operation, page or button | also its row in `packages/core/test/operations.test.ts` or `pages.test.ts`, which the compiler or a test asks for |
| Anything that others call | also `catalogue.json`, with the tests that fail when it breaks |
| What opens something: a code, link, token, pass or key | also its row in `packages/core/test/ends.test.ts` |
| A test of behavior | `packages/core/test/`, over HTTP with `support.ts`, or with everybody in `cast.ts` |
| A test of what must hold on every database | `packages/core/test/conformance.ts` |

## Rules

| Rule | Enforced by |
| --- | --- |
| `packages/core` and `packages/client` use web APIs only: no `node:` imports, `Buffer` or `process` | lint |
| `packages/client` needs only `effect`, which the product installs, its share dialog needs nothing, and both packages can be installed and imported | `packages/cli/test/package.test.ts` |
| Import files with their `.ts` extension. No import cycles, floating promises or `any` | lint |
| SQL runs unchanged on SQLite and Postgres. Only `?` parameters, at most 100 for each statement | `conformance.ts`, on both in CI |
| What ends access carries `mustWin`, so that on Postgres nobody can keep it from succeeding by changing the same rows | `targets/node/test/postgres.test.ts` |
| On Postgres nothing outlives its transaction, and the login owns its database and nothing more | `targets/node/test/postgres.test.ts` |
| A new field of an operation is left out until its schema has it | the schemas in `packages/core/src/inputs.ts` |
| What agents did is stored without anything that somebody wrote | `Action` in `api.ts` |
| Every activity has a sentence on the page | the type of `sentence()` |
| Every address, page, button, export and command is in `catalogue.json` | `packages/core/test/catalogue.test.ts` |
| Who gets which products in Kit is what a short model says, for every combination | `packages/core/test/permitted.test.ts`, more of it at night |
| What somebody had begun with an account is over once the address is proved, and what is taken away is gone when we say so | `packages/core/test/taking-back.ts`, `packages/core/test/ending.ts` |
| Released migration steps never change, and a database of 0.2.3 opens | `packages/core/test/upgrade.ts` |
| At most 500 lines in a file. Longer ones only shrink | `scripts/standard.mjs`, `standard.json` |

## Judgment

Nothing fails when you skip these, so read them.

- When a test or a rule looks wrong, or after three tries that failed, stop and say so in the pull request. Do not
  change the check. `scripts/standard.mjs` and `guard.yml` are copies from agent-kit.
- Behaviour belongs in `packages/core`. If a fix is only needed on one database, the port is leaking.
- A server and its projects are upgraded apart. A new field of the API is optional for the reader.
- What servers have stored keeps working. Append a migration step, never edit one that was released.
- Decide inside the transaction. A check before it is only there to give a good reason.
- What changes an organization and its activity entry (`logged`) go in the same batch.
- Principals are never reused, and nothing resolves an email address to a stranger's account.
- Expected failures are tagged errors with a message that says what to do next. `promises.ts` makes the `AccessError` of
  them that others know. A function names in its type the services that it touches, so keep those few.
- Never log or store: tokens, secrets, passwords, or what somebody typed.
- Comments say why, not what. No dead code, no speculative options.
- Releases are plain numbers. All packages have the same one.

Commands: `pnpm check`, or its parts `pnpm standard`, `pnpm lint`, `pnpm typecheck` and `pnpm test`. `pnpm format`
fixes what it can, `pnpm dev` starts the server. After a change of SQL also run
`pnpm --filter @agent-access/node test:containers packages/core targets`, which needs Docker.
