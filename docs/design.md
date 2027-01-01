# Design

## The idea

Agent Kit is a set of projects: Harness, Memory, Brain, Office, Whiteboard, Tables, Sites. Each can be
used alone. Agent Access is what they share when they are used together: one sign-in, one list of
people, one place where an admin decides.

It has to serve two products with the same code.

| | Enterprise | Consumer |
| --- | --- | --- |
| Runs | In the company's own cloud | As a service on the internet |
| People sign in with | Their company account (Entra ID, Okta, any OpenID Connect) | Google. Others are one more entry in a list |
| Organizations | One. Whoever signs in with the company account is in it | People make one, or accept an invitation to one |
| Credits | No limit, but use is recorded | Each organization has a balance, and what its people use is taken off it |

The difference is settings, not code: `SIGN_UP`, the sign-in providers, and `CREDITS`.

## Who decides what

**Agent Access knows people.** Accounts, organizations, groups, invitations, which agents a person has
connected, rules, credits.

**Each project knows its items.** Who may open a board stands in the whiteboard's own database, next to
the board. So opening one needs no second server, and a share and its item change in one transaction.

Between them goes one small thing, the **principal**: a text such as `group:grp_x9…` that a project
stores with a role, and never has to understand. To decide whether somebody may open an item, a project
takes the principals from that person's identity and looks for them in the item's list.

| Principal | Stands for |
| --- | --- |
| `member:org:person` | A colleague, as part of that organization |
| `group:…`, `organization:…` | Whoever is in it now |
| `invite:…` | Someone from outside |
| `person:…` | An account, whatever it belongs to. For what is somebody's own |
| `everyone` | The internet |

Three things follow from it.

- **Leaving ends sharing.** A colleague is shared with as a *member*. When they are removed, that
  principal is no longer theirs, and every board, site and file that was shared with them is closed to
  them. Nobody has to go through the projects one by one. If they come back, so does their access.
- **Outsiders can be shared with before they have an account.** The invitation is a principal from the
  moment it is made. The project shares with it at once and it begins to work when it is accepted.
  Inviting the same address to the same item again makes a new link and ends the old one, but keeps the
  principal, so what was shared with it stays shared.
- **An address is not a person.** Typing `anna@example.com` finds a colleague, whom an admin let in, or
  makes an invitation. It never finds a stranger who merely claims that address.

## One socket, three plugs

A project asks who somebody is through one interface, `People` in the client, and chooses what stands behind
it when it starts: Agent Access, an owner key for one person alone, or the app that the project is part of.
All three give the same thing, an identity with principals, and pass the same tests.

- **The project has one way to decide.** It never asks which kind it runs with, so there is no second path
  that is tested less and forgets a check.
- **They say who somebody is, and never what they may open.** Finer rules, such as who edits which column,
  stay in the project that has columns.
- **Agent Access does not know the projects.** One more project needs no change here.
- **Alone means one person.** Passwords, invitations and teams exist once, here, and not in seven projects.

## How a removal reaches the projects

They ask. An identity is kept for a minute at most, so a removal is felt everywhere within a minute.
Nothing has to be delivered, so nothing can get lost. If Agent Access cannot be reached, a project goes
on with what it last heard for ten more minutes, then refuses. An answer of "no such person" counts at
once.

## Signing in

Agent Access is an OpenID Connect provider for the projects, and an OAuth 2.1 server for agents. Both
are standards, so a project may use any library instead of our client, and Claude, Codex and the others
connect without knowing about us.

- **A project** sends the browser to `/oauth2/authorize`, gets a code, and trades it for the person's id.
  Its client is made by the server's operator, so nobody is asked to allow it.
- **An agent** goes to a project's `/mcp`, or an address below it, is told that Agent Access gives out the
  tokens, and sends its person there. The person picks the organization it works for and what it may do. A
  token works for one project only. Tokens are looked up on every use, so removing a connection ends it at once.
- **A key** does the same for agents that cannot open a browser.

These two need different tokens from the same library: projects get signed identity tokens, agents get
tokens that can be taken back. So there are two instances of better-auth over one set of tables.

People sign in with the providers in the settings. A server without any has passwords instead, for those
who were invited. The operator can always use the owner key.

An address counts as confirmed when a provider says so, when the operator made the invitation or a link
to sign in, or when somebody opened a link for a new password that was emailed to it. An emailed
invitation does not confirm it, because whoever invited has seen that link too. When
someone confirms an address that an unconfirmed account already uses, they get that account, and
every way in which its earlier holder could act as them ends. What that holder did stays, also whom they let into an
organization or invited.

## Organizations

A person can be in several. An **admin** manages people, groups, rules and spending. A **member** uses
the projects and sees the directory. A **guest** is in none, and opens only what they were invited to.

An organization always has an admin: the last one cannot leave or be demoted.

A provider can belong to an organization (`OIDC_ORGANIZATION`). Whoever signs in with it for the first
time joins, and the organization is made if it is not there. Someone who was removed does not join again
by signing in: only an admin brings them back.

## Credits

A balance belongs to an organization. The rows in `usage` are the only thing that takes from it, and
those in `credit_grants` the only thing that adds to it.

An agent's work has no price until it is done. So a project **reserves** what it may cost, does the
work, and **settles** what it did cost. Between the two, nobody else can spend the reserved part, so ten
runs that start together cannot each spend the last credit. A reservation that is never settled (the
server died) ends by itself.

- The same `reference` again returns the same reservation while it is open, so a repeated request costs
  nothing. If it ran out or was settled with nothing, credits are held anew. If it was paid, it is refused.
- Settling may come to more than was reserved. The work is done, so it is taken, and the balance can go a
  little below zero. The next reservation is refused.
- An admin can limit what each member spends in a month. Work that a project does by itself has no
  person, so only the balance limits it. A connected project is trusted with that.
- A project never decides about money. It says what was done and what it cost.
- Bought credits are added when Stripe says in a signed message that they are paid, and never because
  somebody came back from its page. The id of the payment is the `reference` of the grant, so a message that
  arrives twice adds nothing.

## Trust

- **Connected projects are trusted.** They hold a secret and may ask about any person. Only the operator
  connects one.
- **The owner key opens the API for the operator.** The command `agent-access` sends it as a Bearer token, never as
  a cookie, so no page elsewhere can use it. Wrong keys count as guesses on the sign-in page do. It can connect
  projects, and make organizations and invitations. It cannot act as a person, so what somebody allows an agent
  stays their own answer.
- **Pages of a project are not.** The browser never gets that secret. The share dialog talks to its own
  project, which checks that this person may share this item.
- **An organization's admin has no power outside it.** They cannot confirm addresses, see other
  organizations, or change someone's account.
- **Agents cannot change who has access**, or anything else here. The API is for projects, and what needs
  a person is on the portal's pages.

## Pieces

| | |
| --- | --- |
| `packages/client` | What a project installs: types, the three kinds of people, sign-in, sharing and its dialog, usage. It needs `effect` and nothing else, and the dialog needs nothing |
| `packages/core` | The server: accounts, organizations, credits, OAuth, portal. Web APIs only |
| `packages/cli` | The command `agent-access`, and the same for programs |
| `targets/node` | Runs it on Node with SQLite or Postgres |
| `examples/notes` | A small project that uses all of it |

All of it is written with [Effect](https://effect.website). What goes in and out for others are promises: the server is a
function from `Request` to `Promise<Response>`, and a host gives its database, mail and clock as promises. One file in each
package, `promises.ts`, stands between the two. The library that signs people in (better-auth) keeps its own way of
working, and only two files of `packages/core/src/auth/` speak to it.
