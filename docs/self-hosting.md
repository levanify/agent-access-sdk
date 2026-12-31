# Run it

One container or Node process, and SQLite or Postgres. Nothing else: no queue, no cache, no scheduled
job.

```bash
docker compose up
```

starts it at http://localhost:8788 and prints the owner key, unless you set one. The data is in a volume.

## Settings

| | Needed in production | |
| --- | --- | --- |
| `NODE_ENV` | yes | `production`: refuses weak settings and never prints the owner key |
| `APP_ORIGIN` | yes | Its address: `https://access.example.com` |
| `MASTER_KEY` | yes | Protects signing keys and sessions. `openssl rand -base64 32`. With a new one everybody signs in again, and the rows of `auth_jwks` must be deleted first, because nothing can read them any more |
| `OWNER_KEY` | yes | Whoever has it runs the server. `openssl rand -hex 24`. One that you set is never printed |
| `DATABASE_URL` | no | [Postgres](#postgres). Without it, SQLite in `DATA_DIR` |
| `DATABASE_POOL` | no | The most connections to Postgres from each copy of the server, 1 to 100. 5 if not set |
| `DATA_DIR` | no | Folder for SQLite. `/data` in the container |
| `TRUST_PROXY` | no | `1` behind a proxy that sets `X-Forwarded-For`. Otherwise everybody behind it shares one limit for guesses |
| `SIGN_UP` | no | `invited` (default): only people who were invited, or who belong to `OIDC_ORGANIZATION`. `anyone`: also everybody the providers know |
| `CREDITS` | no | `off` (default): use is recorded and new organizations have no limit. `on`: each has a balance |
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

## Postgres

```bash
DATABASE_URL=postgres://access:password@db.example.com/access
```

The server needs a database of its own and a login that owns it. The login needs no other rights: no superuser, and
none to create logins or databases. An administrator of Postgres makes both once:

```sql
CREATE ROLE access LOGIN PASSWORD '…';
CREATE DATABASE access OWNER access;
```

The address can be that of a pooler such as PgBouncer in transaction mode. The server makes and updates its tables
through it as well, so there is no second address to set. Several copies can share one database and start at the same
time. Together they open at most `DATABASE_POOL` connections for each copy.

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
| `agent-access standard tables --scopes read,write` | Every new organization [gets it by itself](#products-for-everybody) |
| `agent-access new-secret tables --out tables.env` | When a secret was lost, or somebody saw it. The old one stops at once |
| `agent-access disconnect tables` | Nobody can sign in to it any more. The page *Projects* can do this too |

For scripts, set `AGENT_ACCESS_OWNER_KEY`. It is never an argument, because others on the computer can see those. The
key is sent only over `https://`, or to this computer.

A script that connects products can run again. `POST /v1/operator/server` lists what is connected. For a product with
that address or handle, send `update` with its `id`, which keeps its secret, and otherwise `connect`. A second `connect`
with the same MCP address is refused. `ensureProject` in `@agent-access/cli` does all of this when it has the secret.

Whoever has the owner key can do all of this from anywhere that reaches the server. After 20 wrong keys from one
network, it answers nobody there for 15 minutes.

## Agent Kit

[Agent Kit](https://github.com/levanify/agent-kit) is one address through which agents use several products. Connect
it like any project, once for a server:

```bash
agent-access connect kit --url https://kit.example.com --out kit.env
```

Then say which organization may use which product through it. The page *Products* of an organization does the same,
also for a single group. It works at once, without a restart:

```bash
agent-access permit tables --to "Acme" --scopes read,write
agent-access permit tables --to "Acme" --scopes none      # ends it
```

### Products for everybody

A service where people make their own organizations cannot wait for you to permit each one. Say it once for a product:

```bash
agent-access standard tables --scopes read,write             # each organization that is made from now on
agent-access standard tables --scopes read,write --existing  # and those that there are
agent-access standard tables --scopes none                   # not for new ones any more
```

An organization has these products from the moment it is made. Whoever made it, and everybody who joins, can choose them
when they connect an agent to Agent Kit. The page *Projects* does the same, and a program can use
`POST /v1/operator/standard`.

You can still end or change such a permit for one organization. With `--existing`, an organization in which everybody
has a permit for the product keeps that one, so running it twice changes nothing. But one where you had ended it gets it
again. With `none`, nobody loses anything: end it one by one with `permit`.

### What a permit does

A permit only sets the most that agents may do. People still need access in the product itself, and choose the
products when they connect an agent. "All current and future work products" is ticked for them, so a product that
you permit later is there without connecting again. What is personal, such as Memory, is never part of that.

Every project that agents use has a **handle**, one short word that the names of its tools begin with: `tables` gives
`tables_edit_base`. It is made from the name, and `--handle` sets another. Any app of yours with an MCP address works
in Kit this way. Nothing in Kit has to change for it.

Kit has no keys: scripts use a key for each product.

### What agents did

The page *Agent actions* of an organization lists each call of an agent: who, with which app, in which product, which
tool, and how it ended. It never has what was in the call. Of a personal product it says only that something was done,
also about what was done before the product became personal. Products report what they did, and Kit what it asked for, so
a call whose answer was lost shows as not confirmed. The list keeps 90 days.

A program can keep its own copy with `POST /v1/operator/actions` and the owner key. Send
`{ "organization": "org_…" }`, and from then on also `after` with the `next` of the last answer, which is always there.
Each call comes once, oldest first, half a minute after it was recorded. An empty list means that there is nothing new
yet. A copy keeps what was read before a product became
personal. When a product reports later than Kit did, its action has `replaces`: the `id` of the one that it stands for.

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

### From 0.2 to 0.3

The setting `KIT_POLICY` is gone. The database now holds which project is Kit, which are personal, and who may use what
through Kit. People, organizations, products, keys and connected agents stay as they are. Agents that go through Kit
get nothing there from the moment you update until step 5, and then go on without connecting again.

1. Make a backup.
2. Keep a copy of `KIT_POLICY` and remove it. The server does not start while it is set.
3. Update this server and Agent Kit together. Kit 0.2 cannot work with this server. Products may stay on 0.2.
4. Run `agent-access list`. Agent Kit must be "the gateway", and every project under `personal` in your copy must say
   "personal". The update knows them by what people chose. Where nobody had chosen anything, say it now:

   ```bash
   agent-access update "Agent Kit" --kind gateway
   agent-access update memory --kind personal
   ```

   Do this before the next step. Otherwise what is personal is open to every agent that was allowed all work products.
5. Repeat each of `grants` in your copy, with an id or name for the product, and the `principals` one by one:

   ```bash
   agent-access permit tables --to "Acme" --scopes read,write
   agent-access permit tables --to group:grp_… --scopes read
   ```

Products report what agents did from version 0.3 on. Until then, only what Kit asked for is in *Agent actions*.
