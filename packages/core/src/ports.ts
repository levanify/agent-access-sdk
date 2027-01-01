/** What a cloud has to supply. Everything else lives in this package and is the same everywhere. */

export type SqlValue = string | number | null;

export interface Statement {
  /** Uses `?` for parameters, at most 100 of them. */
  sql: string;
  params?: SqlValue[];
  /**
   * It ends what somebody may do, so its batch must get through even while they keep changing the same
   * rows. For a database that gives up a batch when others were faster. The rest can ignore it.
   */
  mustWin?: boolean;
}

export interface SqlResult<Row = Record<string, SqlValue>> {
  rows: Row[];
  /** Rows inserted, updated or deleted. */
  changes: number;
}

/**
 * A SQL database reached through atomic batches: every statement commits or none does. To make a
 * batch conditional, start it with `guard()` from `db/sql.ts`.
 *
 * SQL must run unchanged on SQLite and Postgres. Store JSON as TEXT, times as ISO strings, booleans
 * as 0/1, credits as BIGINT.
 *
 * Drivers must: throw `GuardFailed` when the CHECK on `guards` fails; return counts and sums as
 * numbers; and run a batch as if no other batch ran at the same time.
 */
export interface Sql {
  readonly dialect: "sqlite" | "postgres";
  batch(statements: Statement[]): Promise<SqlResult[]>;
}

/** Sends one outbound request without following redirects. Node checks DNS and pins the address. */
export type Outbound = (request: Request) => Promise<Response>;

/** Plain text only: nothing in it can be hidden, and names need no escaping. */
export interface Mail {
  to: string;
  subject: string;
  text: string;
}
export type SendMail = (mail: Mail) => Promise<void>;

export interface Ports {
  /** A best-effort observer. Its arguments exclude tokens and request bodies. */
  audit?(entry: {
    trace?: string;
    operation: string;
    project: string;
    status: number;
    ms: number;
  }): void;
  db: Sql;
  outbound: Outbound;
  /** Absent when there is no mail server: links are then shown, for people to pass on. */
  mail?: SendMail | undefined;
  now(): Date;
  /** Run work after the response. */
  defer(work: Promise<unknown>): void;
}

/** An OpenID Connect provider that people sign in with: Google, Entra ID, Okta, Keycloak. */
export interface Provider {
  /** Part of the callback address, so it must stay the same. */
  id: string;
  /** On the button: "Continue with …". */
  label: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  /**
   * Only these addresses may come in. Naming them also says that the provider can be believed about
   * them, for those that never mark an address as verified, such as Entra ID.
   */
  domains?: string[];
  /** Whoever comes in through this provider for the first time joins it. Made when missing. */
  organization?: string;
}

/** An amount of credits that people can buy. */
export interface Pack {
  credits: number;
  /** In the smallest unit of the currency: cents, or whole yen. */
  price: number;
  currency: string;
}

/** What a host supplied. */
export interface Context {
  ports: Ports;
  config: Config;
}

export interface Config {
  /** Where the portal, the API and sign-in are, for example `https://access.example.com`. */
  appOrigin: string;
  /** At least 32 random bytes, base64. Signs sessions and encrypts the signing keys. */
  masterKey: string;
  /** Signs its holder in as the operator of this server. */
  ownerKey: string;
  /** `anyone`: a stranger gets an account by signing in with a provider, and may make organizations. */
  signUp: "anyone" | "invited";
  /** False: use is recorded and never refused for lack of credits. */
  credits: boolean;
  /** Absent: only the operator adds credits. */
  payments?: { secretKey: string; webhookSecret: string; packs: Pack[] };
  /** Without any, invited people choose a password. */
  providers: Provider[];
}
