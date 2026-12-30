/** A server without a network or a real database, and people with browsers who use it. */
import { DatabaseSync } from "node:sqlite";
import type {
  Api,
  Failure,
  Identity,
  Operation,
  Principal,
  ProjectKind,
  Scope,
} from "@agent-access/client";
import { GuardFailed } from "../src/db/sql.ts";
import {
  type Config,
  createAccess,
  type Mail,
  migrate,
  type Ports,
  type Sql,
  type SqlResult,
} from "../src/index.ts";

export function memorySql(): Sql {
  const db = new DatabaseSync(":memory:");
  return {
    dialect: "sqlite",
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results: SqlResult[] = statements.map(({ sql, params = [] }) => {
          // Some databases refuse more, and nothing else here would notice before that.
          if (params.length > 100) throw new Error(`${params.length} parameters in: ${sql}`);
          const rows = db.prepare(sql).all(...params) as SqlResult["rows"];
          const { n } = db.prepare("SELECT changes() AS n").get() as { n: number };
          return { rows, changes: n };
        });
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        if (/CHECK constraint failed: ok = 1/.test((error as Error).message))
          throw new GuardFailed();
        throw error;
      }
    },
  };
}

/** Runs `meanwhile` just before the first batch that contains this text. */
export function interruptible() {
  const db = memorySql();
  let waiting: { text: string; meanwhile: () => Promise<unknown> } | null = null;
  const batch: Sql["batch"] = async (statements) => {
    const now = waiting;
    if (now && statements.some(({ sql }) => sql.includes(now.text))) {
      waiting = null;
      await now.meanwhile();
    }
    return db.batch(statements);
  };
  return {
    db: { ...db, batch } as Sql,
    before(text: string, meanwhile: () => Promise<unknown>) {
      waiting = { text, meanwhile };
    },
    happened: () => waiting === null,
  };
}

export const OWNER_KEY = "test-owner-key-test-owner";
export const testConfig: Config = {
  appOrigin: "http://localhost:8788",
  masterKey: "dGVzdC1tYXN0ZXIta2V5LTMyLWJ5dGVzLWxvbmctISE=",
  ownerKey: OWNER_KEY,
  signUp: "invited",
  credits: true,
  providers: [],
};

export interface Project {
  id: string;
  secret: string;
  origin: string;
  callback: string;
  resource: string;
}

export class World {
  readonly config: Config;
  readonly ports: Ports & { clock: Date };
  /** Waits for work that was put off until after the response. */
  deferred: Promise<unknown>[] = [];
  /** What was sent, when the world was started with `mail`. */
  readonly mails: Mail[];
  #access: (request: Request) => Promise<Response>;

  private constructor(db: Sql, config: Config, clock: Date, mails: Mail[] | null) {
    this.config = config;
    this.mails = mails ?? [];
    const ports = {
      db,
      clock,
      outbound: async () => new Response("no network", { status: 500 }),
      ...(mails && { mail: async (mail: Mail) => void mails.push(mail) }),
      now: () => ports.clock,
      defer: (work: Promise<unknown>) => void this.deferred.push(work),
    };
    this.ports = ports;
    this.#access = createAccess(ports, config);
  }

  static async start(
    { mail = false, ...options }: Partial<Config> & { mail?: boolean } = {},
    db: Sql = memorySql(),
    clock = new Date(),
  ) {
    await migrate(db);
    return new World(db, { ...testConfig, ...options }, clock, mail ? [] : null);
  }

  fetch(path: string, init?: RequestInit): Promise<Response> {
    return this.#access(new Request(new URL(path, this.config.appOrigin), init));
  }

  async operator(): Promise<Browser> {
    const browser = new Browser(this);
    await browser.post("/signin", {
      with: "owner-key",
      key: OWNER_KEY,
      name: "Olive Owner",
      email: "olive@example.com",
    });
    return browser;
  }

  /** Registers a project the way the command `agent-access` does it. Somebody has to run the server. */
  async project(
    name = "Boards",
    scopes = ["read", "write"],
    origin = `https://${name.toLowerCase()}.example.com`,
    path = "/mcp",
    kind: ProjectKind = "work",
  ): Promise<Project> {
    const callback = `${origin}/access/callback`;
    const resource = `${origin}${path}`;
    const response = await this.fetch("/v1/operator/connect", {
      method: "POST",
      headers: { authorization: `Bearer ${OWNER_KEY}` },
      body: JSON.stringify({ name, url: origin, callback, resource, scopes, kind }),
    });
    const { id, secret } = (await response.json()) as { id: string; secret: string };
    return { id, secret, origin, callback, resource };
  }

  /** Kit, which every server has at most once. */
  gateway(scopes = ["read", "write"]): Promise<Project> {
    return this.project("Agent Kit", scopes, "https://kit.example.com", "/mcp", "gateway");
  }

  async operate(operation: string, body: unknown): Promise<unknown> {
    const response = await this.fetch(`/v1/operator/${operation}`, {
      method: "POST",
      headers: { authorization: `Bearer ${OWNER_KEY}` },
      body: JSON.stringify(body),
    });
    const answer: unknown = await response.json();
    if (!response.ok) throw new Error((answer as Failure).error.message);
    return answer;
  }
  /** Lets somebody use a product through Kit. No scopes ends it. */
  async permit(project: Project, principal: Principal, scopes: Scope[] = ["read", "write"]) {
    await this.operate("permit", { project: project.id, principal, scopes });
  }

  ask(
    project: Pick<Project, "id" | "secret">,
    operation: string,
    body: unknown,
  ): Promise<Response> {
    return this.fetch(`/v1/${operation}`, {
      method: "POST",
      headers: { authorization: `Basic ${btoa(`${project.id}:${project.secret}`)}` },
      body: JSON.stringify(body),
    });
  }
  async call<Name extends Operation>(
    project: Project,
    operation: Name,
    input: Api[Name]["input"],
  ): Promise<Api[Name]["output"]> {
    const response = await this.ask(project, operation, input);
    const body = await response.json();
    if (!response.ok) throw new Error((body as Failure).error.code, { cause: body });
    return body as Api[Name]["output"];
  }
  async principals(project: Project, person: string): Promise<string[]> {
    const identity: Identity = await this.call(project, "identity", { person });
    return identity.principals;
  }
}

type Form = Record<string, string | string[]>;

/** Keeps cookies, and sends the Origin of the page a form is on. */
export class Browser {
  readonly world: World;
  readonly cookies = new Map<string, string>();
  address = "203.0.113.1";
  /** Known after `whoAmI`. */
  id = "";

  constructor(world: World) {
    this.world = world;
  }

  async send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("x-forwarded-for", this.address);
    if (this.cookies.size)
      headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await this.world.fetch(path, { ...init, headers });
    for (const cookie of response.headers.getSetCookie()) {
      const [, name = "", value = ""] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
      if (/max-age=0/i.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }

  post(path: string, form: Form = {}, origin: string | null = this.world.config.appOrigin) {
    const pairs = Object.entries(form).flatMap(([name, value]) =>
      [value].flat().map((each): [string, string] => [name, each]),
    );
    return this.send(path, {
      method: "POST",
      body: new URLSearchParams(pairs),
      headers: origin === null ? {} : { origin },
    });
  }

  /** Sends one of the portal's forms and returns the page it leads to. Fails if it was refused. */
  async submit(path: string, action: string, form: Form = {}): Promise<string> {
    const response = await this.post(path, { do: action, ...form });
    if (response.status === 303) return this.page(location(response));
    const text = await response.text();
    if (!response.ok) throw new Error(problem(text) ?? `status ${response.status}`);
    return text;
  }

  async page(path: string): Promise<string> {
    return (await this.send(path)).text();
  }
}

export const location = (response: Response) => response.headers.get("location") ?? "";
export const problem = (page: string) =>
  /class="failed"[^>]*>([^<]+)</.exec(page)?.[1]?.replaceAll("&#39;", "'") ?? null;
/** A link or key that a page shows this once. */
export const shown = (page: string) => /<pre>([^<]+)</.exec(page)?.[1] ?? "";

/** Creates an organization and returns its id. */
export async function organization(browser: Browser, name = "Acme"): Promise<string> {
  const page = await browser.submit("/", "create", { name });
  return /\/organizations\/(org_\w+)/.exec(page)?.[1] ?? "";
}

/** Invites somebody to an organization, and accepts as them with a new account. */
export async function join(
  admin: Browser,
  organizationId: string,
  person: { name: string; email: string; role?: string },
): Promise<Browser> {
  const page = await admin.submit(`/organizations/${organizationId}/people`, "invite", {
    email: person.email,
    role: person.role ?? "member",
  });
  return acceptAsNew(admin.world, shown(page), person.name);
}

/** Opens an invitation as somebody without an account. */
export async function acceptAsNew(world: World, link: string, name: string): Promise<Browser> {
  const browser = new Browser(world);
  const response = await browser.post(link, { name, password: "a long password" });
  if (response.status !== 303) throw new Error(problem(await response.text()) ?? "not accepted");
  return browser;
}

const encode = (bytes: Uint8Array | ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
export const base64url = encode;
export async function challengeFor(verifier: string): Promise<string> {
  return encode(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
}

export const VERIFIER = "v".repeat(64);
interface Tokens {
  access_token: string;
  id_token?: string;
  refresh_token?: string;
}

type Claims = Record<string, unknown> & { sub: string };

/** Signs in to a project in this browser and returns the person's id, as the project learns it. */
export async function signInTo(browser: Browser, project: Project) {
  const query = new URLSearchParams({
    ...{ client_id: project.id, redirect_uri: project.callback, response_type: "code" },
    ...{ scope: "openid profile email", state: "s", nonce: "n", code_challenge_method: "S256" },
    code_challenge: await challengeFor(VERIFIER),
  });
  const answer = await browser.send(`/oauth2/authorize?${query}`);
  const back = new URL(location(answer), browser.world.config.appOrigin);
  if (!back.href.startsWith(project.callback)) throw new Error(`sent to ${back.href}`);
  const response = await browser.world.fetch("/oauth2/token", {
    method: "POST",
    headers: { authorization: `Basic ${btoa(`${project.id}:${project.secret}`)}` },
    body: new URLSearchParams({
      ...{ grant_type: "authorization_code", redirect_uri: project.callback },
      ...{ code: back.searchParams.get("code") ?? "", code_verifier: VERIFIER },
    }),
  });
  const tokens = (await response.json()) as Tokens;
  if (!tokens.id_token) throw new Error(JSON.stringify(tokens));
  const payload = tokens.id_token.split(".")[1] ?? "";
  const claims = JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/"))) as Claims;
  browser.id = claims.sub;
  return { claims, tokens };
}
/** For tests that need only the id. */
export async function idOf(browser: Browser, project: Project): Promise<string> {
  return browser.id || (await signInTo(browser, project)).claims.sub;
}

export const AGENT_CALLBACK = "http://127.0.0.1:33418/callback";
export async function registerAgent(world: World, more: Record<string, unknown> = {}) {
  const response = await world.fetch("/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Claude",
      redirect_uris: [AGENT_CALLBACK],
      token_endpoint_auth_method: "none",
      ...more,
    }),
  });
  return ((await response.json()) as { client_id: string }).client_id;
}

/** Sends the person to the consent page and returns it with the request it carries. */
export async function askConsent(
  browser: Browser,
  client: string,
  more: Record<string, string> = {},
) {
  const query = new URLSearchParams({
    ...{ client_id: client, redirect_uri: AGENT_CALLBACK, response_type: "code", state: "s" },
    ...{ code_challenge: await challengeFor(VERIFIER), code_challenge_method: "S256", ...more },
  });
  const answer = await browser.send(`/oauth2/authorize?${query}`);
  const page = await browser.page(location(answer));
  const request = /name="request" value="([^"]+)"/.exec(page)?.[1]?.replaceAll("&amp;", "&") ?? "";
  return { page, request };
}

/** Connects an agent to a project as whoever uses this browser. */
export async function connectAgent(
  browser: Browser,
  project: Project,
  organizationId: string,
  scope: string[] = ["read", "write", "offline_access"],
  client?: string,
  products: string[] = [],
) {
  const id = client ?? (await registerAgent(browser.world));
  const { request, page } = await askConsent(browser, id, { resource: project.resource });
  const ticked = [...page.matchAll(/<input[^>]*name="product[^>]*>/g)].flatMap(([box]) =>
    / checked/.test(box) ? (/value="([^"]+)"/.exec(box)?.[1] ?? []) : [],
  );
  const answer = await browser.post("/oauth2/consent", {
    ...{ request, scope, organization: organizationId, answer: "allow" },
    product: products.flatMap((product) => (product === "*" ? ticked : product)),
    ...(products.includes("*") && { allProducts: "yes" }),
  });
  const code = new URL(location(answer)).searchParams.get("code") ?? "";
  const tokens = await agentTokens(browser.world, id, {
    ...{ grant_type: "authorization_code", code, redirect_uri: AGENT_CALLBACK },
    ...{ code_verifier: VERIFIER, resource: project.resource },
  });
  return { client: id, ...tokens };
}
export async function agentTokens(world: World, client: string, form: Record<string, string>) {
  const response = await world.fetch("/oauth2/token", {
    method: "POST",
    body: new URLSearchParams({ client_id: client, ...form }),
  });
  return (await response.json()) as Tokens & { error?: string };
}
