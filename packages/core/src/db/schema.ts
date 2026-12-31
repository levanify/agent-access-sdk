/**
 * Append a step, never edit one: servers have run the earlier ones. The first group is better-auth's
 * schema under our naming: `auth/adapter.ts` turns model `oauthClient`, field `clientId` into
 * `auth_oauth_client.client_id`. A test checks that every field better-auth knows has a column, so an
 * upgrade that adds one fails there and not in production.
 */
import type { Sql } from "../ports.ts";
import { first } from "./sql.ts";

export const MIGRATIONS: string[][] = [
  [
    `CREATE TABLE guards (ok INTEGER NOT NULL CHECK (ok = 1))`,

    // `is_admin` and `signed_out_at` are ours; better-auth does not see them.
    `CREATE TABLE auth_user (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      email_verified INTEGER NOT NULL, image TEXT, is_admin INTEGER NOT NULL DEFAULT 0,
      signed_out_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    `CREATE UNIQUE INDEX auth_user_one_admin ON auth_user (is_admin) WHERE is_admin = 1`,
    `CREATE TABLE auth_session (
      id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL, expires_at TEXT NOT NULL,
      ip_address TEXT, user_agent TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    `CREATE INDEX auth_session_by_user ON auth_session (user_id)`,
    `CREATE TABLE auth_account (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, provider_id TEXT NOT NULL, user_id TEXT NOT NULL,
      access_token TEXT, refresh_token TEXT, id_token TEXT, access_token_expires_at TEXT,
      refresh_token_expires_at TEXT, scope TEXT, password TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (provider_id, account_id))`,
    `CREATE INDEX auth_account_by_user ON auth_account (user_id)`,
    `CREATE TABLE auth_verification (
      id TEXT PRIMARY KEY, identifier TEXT NOT NULL, value TEXT NOT NULL, expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    `CREATE INDEX auth_verification_by_identifier ON auth_verification (identifier)`,
    `CREATE TABLE auth_oauth_client (
      id TEXT PRIMARY KEY, client_id TEXT NOT NULL UNIQUE, client_secret TEXT, client_discovery_id TEXT,
      disabled INTEGER, skip_consent INTEGER, enable_end_session INTEGER, subject_type TEXT, scopes TEXT,
      client_credentials_scopes TEXT, user_id TEXT, created_at TEXT, updated_at TEXT, name TEXT, uri TEXT,
      icon TEXT, contacts TEXT, tos TEXT, policy TEXT, software_id TEXT, software_version TEXT,
      software_statement TEXT, redirect_uris TEXT NOT NULL, post_logout_redirect_uris TEXT,
      backchannel_logout_uri TEXT, backchannel_logout_session_required INTEGER,
      token_endpoint_auth_method TEXT, application_type TEXT, jwks TEXT, jwks_uri TEXT, grant_types TEXT,
      response_types TEXT, require_pkce INTEGER, dpop_bound_access_tokens INTEGER, reference_id TEXT,
      metadata TEXT)`,
    `CREATE TABLE auth_oauth_resource (
      id TEXT PRIMARY KEY, identifier TEXT NOT NULL UNIQUE, name TEXT NOT NULL, access_token_ttl INTEGER,
      refresh_token_ttl INTEGER, signing_algorithm TEXT, signing_key_id TEXT, allowed_scopes TEXT,
      custom_claims TEXT, dpop_bound_access_tokens_required INTEGER, disabled INTEGER, created_at TEXT,
      updated_at TEXT, policy_version INTEGER, metadata TEXT)`,
    `CREATE TABLE auth_oauth_client_resource (
      id TEXT PRIMARY KEY, client_id TEXT NOT NULL, resource_id TEXT NOT NULL, metadata TEXT,
      created_at TEXT, UNIQUE (client_id, resource_id))`,
    `CREATE TABLE auth_oauth_refresh_token (
      id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, client_id TEXT NOT NULL, session_id TEXT,
      user_id TEXT NOT NULL, reference_id TEXT, authorization_code_id TEXT, resources TEXT,
      requested_user_info_claims TEXT, expires_at TEXT, created_at TEXT, revoked TEXT, rotated_at TEXT,
      rotation_replay_response TEXT, rotation_replay_expires_at TEXT, auth_time TEXT, confirmation TEXT,
      scopes TEXT NOT NULL)`,
    `CREATE INDEX auth_oauth_refresh_token_by_user ON auth_oauth_refresh_token (user_id, client_id)`,
    `CREATE INDEX auth_oauth_refresh_token_by_session ON auth_oauth_refresh_token (session_id)`,
    `CREATE INDEX auth_oauth_refresh_token_by_code ON auth_oauth_refresh_token (authorization_code_id)`,
    `CREATE TABLE auth_oauth_access_token (
      id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, client_id TEXT NOT NULL, session_id TEXT,
      user_id TEXT, reference_id TEXT, authorization_code_id TEXT, resources TEXT,
      requested_user_info_claims TEXT, refresh_id TEXT, expires_at TEXT, created_at TEXT, revoked TEXT,
      confirmation TEXT, scopes TEXT NOT NULL)`,
    `CREATE INDEX auth_oauth_access_token_by_user ON auth_oauth_access_token (user_id, client_id)`,
    `CREATE INDEX auth_oauth_access_token_by_session ON auth_oauth_access_token (session_id)`,
    `CREATE INDEX auth_oauth_access_token_by_code ON auth_oauth_access_token (authorization_code_id)`,
    `CREATE TABLE auth_oauth_consent (
      id TEXT PRIMARY KEY, client_id TEXT NOT NULL, user_id TEXT, reference_id TEXT, resources TEXT,
      requested_user_info_claims TEXT, scopes TEXT NOT NULL, created_at TEXT, updated_at TEXT)`,
    `CREATE INDEX auth_oauth_consent_by_user ON auth_oauth_consent (user_id, client_id)`,
    `CREATE TABLE auth_oauth_client_assertion (id TEXT PRIMARY KEY, expires_at TEXT NOT NULL)`,
    `CREATE TABLE auth_jwks (
      id TEXT PRIMARY KEY, public_key TEXT NOT NULL, private_key TEXT NOT NULL, created_at TEXT NOT NULL,
      expires_at TEXT, alg TEXT, crv TEXT)`,

    // Ours from here on. Tokens, keys and secrets are stored only as hashes.
    `CREATE TABLE organizations (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, provider_id TEXT UNIQUE, created_at TEXT NOT NULL,
      share_outside INTEGER NOT NULL DEFAULT 1, share_publicly INTEGER NOT NULL DEFAULT 1,
      credits BIGINT NOT NULL DEFAULT 0, unlimited INTEGER NOT NULL DEFAULT 0, member_limit BIGINT)`,
    `CREATE TABLE memberships (
      organization_id TEXT NOT NULL, person_id TEXT NOT NULL, role TEXT NOT NULL,
      joined_at TEXT NOT NULL, PRIMARY KEY (organization_id, person_id))`,
    `CREATE INDEX memberships_by_person ON memberships (person_id)`,
    `CREATE TABLE people_groups (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL)`,
    `CREATE INDEX people_groups_by_organization ON people_groups (organization_id)`,
    `CREATE TABLE group_members (
      group_id TEXT NOT NULL, person_id TEXT NOT NULL, PRIMARY KEY (group_id, person_id))`,
    `CREATE INDEX group_members_by_person ON group_members (person_id)`,
    // `role` is null for an invitation to a single item, which makes nobody a member. `by_operator`:
    // whoever opens the link is believed about the address.
    `CREATE TABLE invitations (
      id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, organization_id TEXT NOT NULL,
      email TEXT NOT NULL, role TEXT, about TEXT NOT NULL, return_to TEXT NOT NULL,
      invited_by TEXT NOT NULL, by_operator INTEGER NOT NULL, created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL, accepted_by TEXT, accepted_at TEXT)`,
    `CREATE INDEX invitations_by_organization ON invitations (organization_id)`,
    `CREATE INDEX invitations_by_person ON invitations (accepted_by)`,
    `CREATE INDEX invitations_by_email ON invitations (email)`,
    // The id is also its OAuth client id. `resource` is the address of its MCP server.
    `CREATE TABLE projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, resource TEXT UNIQUE,
      scopes TEXT NOT NULL, secret_hash TEXT NOT NULL, created_at TEXT NOT NULL)`,
    // What an agent was allowed: by consent (`client_id`) or with a key (`key_hash`).
    `CREATE TABLE connections (
      id TEXT PRIMARY KEY, person_id TEXT NOT NULL, project_id TEXT NOT NULL, organization_id TEXT,
      client_id TEXT, key_hash TEXT UNIQUE, name TEXT NOT NULL, scopes TEXT NOT NULL,
      created_at TEXT NOT NULL, last_used_at TEXT, UNIQUE (person_id, client_id, project_id))`,
    `CREATE INDEX connections_by_organization ON connections (organization_id)`,
    // `person_id` is null for what a project does by itself. `reserved_until` is null once the work
    // has been settled.
    `CREATE TABLE usage (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, person_id TEXT,
      project_id TEXT NOT NULL, reference TEXT NOT NULL, what TEXT NOT NULL, credits BIGINT NOT NULL,
      reserved_until TEXT, at TEXT NOT NULL, UNIQUE (project_id, reference))`,
    `CREATE INDEX usage_by_organization ON usage (organization_id, at)`,
    `CREATE INDEX usage_reserved ON usage (organization_id, reserved_until)`,
    `CREATE TABLE credit_grants (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, credits BIGINT NOT NULL, note TEXT NOT NULL,
      reference TEXT NOT NULL UNIQUE, at TEXT NOT NULL)`,
    `CREATE INDEX credit_grants_by_organization ON credit_grants (organization_id, at)`,
    `CREATE TABLE activity (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, at TEXT NOT NULL, person_id TEXT,
      action TEXT NOT NULL, detail TEXT NOT NULL)`,
    `CREATE INDEX activity_by_organization ON activity (organization_id, at)`,
    // Whom the operator removed, so that signing in again does not put them back in the organization.
    `CREATE TABLE removed_accounts (
      provider_id TEXT NOT NULL, account_id TEXT NOT NULL, PRIMARY KEY (provider_id, account_id))`,
    `CREATE TABLE sign_in_links (
      token_hash TEXT PRIMARY KEY, person_id TEXT NOT NULL, expires_at TEXT NOT NULL)`,
    `CREATE TABLE attempts (bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at TEXT NOT NULL)`,
  ],
  [
    `ALTER TABLE connections ADD COLUMN kit_targets TEXT NOT NULL DEFAULT '[]'`,
    `CREATE TABLE kit_passes (token_hash TEXT PRIMARY KEY, source_hash TEXT NOT NULL,
      connection_id TEXT NOT NULL, target_id TEXT NOT NULL, scopes TEXT NOT NULL, expires_at TEXT NOT NULL)`,
    `CREATE INDEX kit_expiry ON kit_passes (expires_at)`,
  ],
  [
    // `handle` is what the names of its tools begin with in Kit. Null when agents cannot use it.
    `ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'work'`,
    `ALTER TABLE projects ADD COLUMN handle TEXT`,
    // Until 0.2.3 a setting said which project was Kit and which were personal. What people chose tells.
    // A handle is made when the operator permits the product again.
    `UPDATE projects SET kind = 'personal' WHERE EXISTS (SELECT 1 FROM connections c
      WHERE REPLACE(c.kit_targets, '"private:' || projects.id || '"', '') <> c.kit_targets)`,
    `UPDATE projects SET kind = 'gateway' WHERE id = (SELECT MIN(project_id) FROM connections
      WHERE kit_targets <> '[]' HAVING COUNT(DISTINCT project_id) = 1)`,
    `CREATE UNIQUE INDEX projects_by_handle ON projects (handle)`,
    `CREATE UNIQUE INDEX projects_one_gateway ON projects (kind) WHERE kind = 'gateway'`,
    // Who may use which product through Kit. The organization is that of the principal.
    `CREATE TABLE product_permits (
      project_id TEXT NOT NULL, principal TEXT NOT NULL, organization_id TEXT NOT NULL,
      scopes TEXT NOT NULL, PRIMARY KEY (project_id, principal))`,
    `CREATE INDEX product_permits_by_organization ON product_permits (organization_id)`,
    // What agents did. `reported_by` is the product itself or the gateway. `agent` is its name then.
    `CREATE TABLE agent_actions (
      reported_by TEXT NOT NULL, id TEXT NOT NULL, organization_id TEXT NOT NULL,
      project_id TEXT NOT NULL, person_id TEXT NOT NULL, connection_id TEXT NOT NULL, agent TEXT,
      trace TEXT, action TEXT NOT NULL, outcome TEXT NOT NULL, item TEXT, ms INTEGER,
      at TEXT NOT NULL, recorded_at TEXT NOT NULL, PRIMARY KEY (reported_by, id))`,
    `CREATE INDEX agent_actions_by_organization ON agent_actions (organization_id, recorded_at, id)`,
    `CREATE INDEX agent_actions_by_trace ON agent_actions (trace)`,
    `CREATE INDEX agent_actions_by_age ON agent_actions (recorded_at)`,
  ],
  [
    // The scopes with which each new organization gets this product in Kit. Null when it does not.
    `ALTER TABLE projects ADD COLUMN standard TEXT`,
  ],
];

/**
 * Bring a database up to date. Safe to call on every start and from several servers at once: each
 * step and its row commit together, and the loser of a race sees the row and moves on.
 */
export async function migrate(db: Sql, migrations: string[][] = MIGRATIONS): Promise<void> {
  await db.batch([{ sql: `CREATE TABLE IF NOT EXISTS migrations (step INTEGER PRIMARY KEY)` }]);
  const applied = async () =>
    (await first<{ n: number }>(db, { sql: `SELECT COUNT(*) AS n FROM migrations` }))?.n ?? 0;
  for (let step = await applied(); step < migrations.length; step++) {
    try {
      await db.batch([
        { sql: `INSERT INTO migrations (step) VALUES (?)`, params: [step] },
        ...(migrations[step] as string[]).map((sql) => ({ sql })),
      ]);
    } catch (error) {
      if ((await applied()) <= step) throw error;
    }
  }
}
