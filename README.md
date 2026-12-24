# Agent Access

One sign-in, one list of people and one admin portal for every product you build with Agent Kit:
Harness, Memory, Brain, Office, Whiteboard, Tables, Sites, and your own.

- **People** sign in with Google, with their company account (Entra ID, Okta, any OpenID Connect), or
  with a password.
- **Organizations** have admins, members and groups. Admins invite people and set the rules.
- **Sharing** works the same in every product: with a colleague, a group, the whole organization,
  somebody outside by email address, or everyone on the internet. One dialog, one web component.
- **Agents** such as Claude and Codex connect over MCP. Each person decides what theirs may do and for
  which organization, and can take it back.
- **Credits** belong to the organization. What its people and agents use is taken off, whichever product
  they use.

When somebody is removed, everything that was shared with them closes in every product within a minute.

> Early. The database may still change in ways that need a fresh start. Have a person review the security
> before strangers use it.

## Try it

```bash
pnpm install
```

```bash
pnpm dev
```

It prints its address (http://localhost:8788) and an owner key to sign in with. Then see two products
work together: [`examples/notes`](examples/notes) is a small notes app that leaves people, sharing and
credits to Agent Access.

## The same server for a company or for the public

| | A company | A service for the public |
| --- | --- | --- |
| Sign-in | `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| Who may have an account | `OIDC_ORGANIZATION=Contoso`: whoever signs in with the company account is in it | `SIGN_UP=anyone`: people make an organization or are invited to one |
| Credits | `CREDITS=off`: use is recorded and not limited | `CREDITS=on`: each organization has a balance |

[All settings and how to run it](docs/self-hosting.md)

## Connect a product

```ts
import { readPeople } from "@agent-access/client";

const people = readPeople(process.env, {
  project: "boards", // Where Agent Access, or one owner key, decides who comes in.
  origin: "https://boards.example.com",
  resource: "https://boards.example.com/mcp",
  scopes: ["read", "write"],
});

const who = await people.who(request); // { person, organizations, principals }
const role = await people.roleOf(board, who); // "viewer" | "commenter" | "editor" | "owner" | null
```

```html
<agent-share src="/boards/1/sharing"></agent-share>
```

[The whole guide](docs/connect.md) takes a product from nothing to sign-in, sharing, agents and credits.
[The design](docs/design.md) says why it is built this way.

## What is not here yet

- Subscriptions, and taking credits back after a refund. People buy an amount of credits once at a time.
- Company sign-in for each organization on one server. Today a server has one company provider.
- SCIM and SAML.
