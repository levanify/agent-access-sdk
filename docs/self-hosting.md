# Run it

One container or Node process, and SQLite or Postgres. Nothing else: no queue, no cache, no scheduled
job.

```bash
docker compose up
```

starts it at http://localhost:8788 and prints the owner key. The data is in a volume.

## Settings

| | Needed in production | |
| --- | --- | --- |
| `NODE_ENV` | yes | `production`: refuses weak settings and never prints the owner key |
| `APP_ORIGIN` | yes | Its address: `https://access.example.com` |
| `MASTER_KEY` | yes | Protects signing keys and sessions. `openssl rand -base64 32`. With a new one everybody signs in again, and the rows of `auth_jwks` must be deleted first, because nothing can read them any more |
| `OWNER_KEY` | yes | Whoever has it runs the server. `openssl rand -hex 24` |
| `DATABASE_URL` | no | Postgres. Without it, SQLite in `DATA_DIR` |
| `DATA_DIR` | no | Folder for SQLite. `/data` in the container |
| `TRUST_PROXY` | no | `1` behind a proxy that sets `X-Forwarded-For`. Otherwise everybody behind it shares one limit for guesses |
| `SIGN_UP` | no | `invited` (default): only people who were invited, or who belong to `OIDC_ORGANIZATION`. `anyone`: also everybody the providers know |
| `CREDITS` | no | `off` (default): use is recorded and new organizations have no limit. `on`: each has a balance |
| `KIT_POLICY` | no | [Agent Kit](#agent-kit) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | no | [Google](#google) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | no | [Company accounts](#company-accounts) |
| `SMTP_URL`, `MAIL_FROM` | no | [Email](#email) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `CREDIT_PACKS` | no | [Payments](#payments) |
| `OIDC_LABEL` | no | Name on the button |
| `OIDC_ORGANIZATION` | no | Whoever signs in with the company account joins this organization. It is made if it is not there |
| `OIDC_DOMAINS` | with Google or `SIGN_UP=anyone` | Email domains that may use it, separated by commas. Without them, whoever runs that provider could sign in as anybody here |

Without a provider, invited people choose a password. With one, passwords are off.

The first person who signs in with the owner key gives their name and address, and becomes the
**operator**: they connect products, add credits, and see all organizations.

## Connect products

```bash
pnpm agent-access connect --server https://access.example.com
```

asks for the owner key, which product it is and where people open it, and shows the three settings that the product
needs. In the container the same command is there already, and knows the server and its key:

```bash
docker compose exec server agent-access connect tables --url https://tables.example.com
```

| | |
| --- | --- |
| `agent-access list` | What is connected |
| `agent-access update tables --url https://new.example.com` | Another address, name, or what agents may do |
| `agent-access new-secret tables --out tables.env` | When a secret was lost, or somebody saw it. The old one stops at once |
| `agent-access disconnect tables` | Nobody can sign in to it any more. The page *Projects* can do this too |

For scripts, set `AGENT_ACCESS_OWNER_KEY`. It is never an argument, because others on the computer can see those. The
key is sent only over `https://`, or to this computer.

Whoever has the owner key can do all of this from anywhere that reaches the server. After 20 wrong keys from one
network, it answers nobody there for 15 minutes.

## Agent Kit

[Agent Kit](https://github.com/levanify/agent-kit) is one address through which agents use several products.
`KIT_POLICY` says which of its connected projects is Kit, and who may use which product through it:

```json
{
  "gateway": "project_kit",
  "personal": ["project_memory"],
  "grants": [
    { "target": "project_office", "principals": ["organization:org_team"], "scopes": ["read", "write"] },
    { "target": "project_memory", "principals": ["group:grp_pilot"], "scopes": ["read", "write"] }
  ]
}
```

A principal is `organization:<id>`, `group:<id>` or `member:<organization>:<person>`, and `agent-access list` has the
ids of the projects. Products under `personal` are never part of "all products": each person ticks them on their
own. The policy only takes away. People still need access to the product itself, and choose the products and
what the agent may do when they connect it.

The server reads it when it starts. Without it Kit gets nothing, also for connections that are there already.
Kit has no keys: scripts use a key for each product.

## Google

In [Google Cloud](https://console.cloud.google.com/auth/clients) create an OAuth client of the type *Web
application* with the redirect address `https://access.example.com/callback/google`.

For a service for the public, also set `SIGN_UP=anyone` and `CREDITS=on`.

## Company accounts

Any OpenID Connect provider. The redirect address is `https://access.example.com/callback/company`.

**Entra ID**: register an application, add that address for *Web*, create a client secret, and add the
optional claim `email` to the ID token.

```bash
OIDC_ISSUER=https://login.microsoftonline.com/<tenant id>/v2.0
OIDC_CLIENT_ID=<application id>
OIDC_CLIENT_SECRET=<secret value>
OIDC_ORGANIZATION=Contoso
OIDC_DOMAINS=contoso.com
```

Entra does not say whether it checked an address, so name your domains in `OIDC_DOMAINS`. If a provider
does say that an address is not verified, nobody can sign in with it, whatever its domain. Use the address
of your own tenant: the shared ones (`common`, `organizations`) are refused, because every company can
sign in there.

Somebody whom an admin or the operator removed does not come back into the organization by signing in
again. An admin has to invite them. Disable people at the provider as
well: they keep a session here until it ends or an admin removes them.

## Email

```bash
SMTP_URL=smtps://user:password@smtp.example.com
MAIL_FROM="Agent Kit <hello@example.com>"
```

Any mail provider with SMTP. `smtp://` starts on port 587 and refuses to go on without encryption. Write
special characters in the password as in a web address: `/` is `%2F`. Set up SPF and DKIM for the domain
at the provider, or the emails end up as spam.

It sends invitations, and links for a new password where people have passwords. Without it, or when an
email cannot be sent, whoever invites passes the link on. Each person can have 50 invitations emailed a
day, and each address gets at most 5; after that the links are only shown.

## Payments

Admins buy credits on *Usage*, and pay on a page of [Stripe](https://dashboard.stripe.com). No card
details reach this server.

```bash
CREDITS=on
CREDIT_PACKS="1000 = 10.00 usd, 5000 = 45.00 usd"
STRIPE_SECRET_KEY=sk_live_…
STRIPE_WEBHOOK_SECRET=whsec_…
```

In Stripe, add a webhook for `https://access.example.com/payments/stripe` with the events
`checkout.session.completed` and `checkout.session.async_payment_succeeded`. It shows the second secret.
Credits are added when that message arrives, once for each payment. Try it with the keys of Stripe's test
mode first.

Prices are written the way people say them, with two decimals or none. Currencies that Stripe counts in
another way, such as HUF and KWD, are refused.

A refund in Stripe does not take credits back. Give each Agent Access server a Stripe account of its own,
or each will report errors for the payments of the other.

## Before strangers use it

- Sign in once with each provider you set up, with an account that was never here.
- Set `TRUST_PROXY=1` if a proxy is in front, and make sure nobody can reach the server around it.
- Let the platform ask `/healthz` whether to restart it, and `/readyz` whether to send people to it. The
  second one fails while the database is away.
- Restore a backup once.
- Collect what it writes to its output, and keep that private: an error can quote what somebody sent.
- Have a person review the security.

## Backups and updates

With SQLite, in the folder of the database:

```bash
sqlite3 agent-access.db ".backup backup.db"
```

Copying the file alone can miss the last changes. With Postgres use `pg_dump`, or the backups of your
provider. Keep `MASTER_KEY` somewhere else. An update changes the database when it starts.
Several servers can share one Postgres database and start at the same time.
