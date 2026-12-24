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
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | no | [Google](#google) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | no | [Company accounts](#company-accounts) |
| `OIDC_LABEL` | no | Name on the button |
| `OIDC_ORGANIZATION` | no | Whoever signs in with the company account joins this organization. It is made if it is not there |
| `OIDC_DOMAINS` | with Google or `SIGN_UP=anyone` | Email domains that may use it, separated by commas. Without them, whoever runs that provider could sign in as anybody here |

Without a provider, invited people choose a password. With one, passwords are off.

The first person who signs in with the owner key gives their name and address, and becomes the
**operator**: they connect products, add credits, and see all organizations.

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

## Backups and updates

Back up the database, and keep `MASTER_KEY` somewhere else. An update changes the database when it starts.
Several servers can share one Postgres database and start at the same time.
