/**
 * Stands in for Agent Access in a project's own tests: several people, organizations, groups, agents
 * and invitations, in memory and without a server. It passes the same tests as the real ones. Never
 * for anything that runs, because whoever asks is signed in.
 */
import { type Directory, roleOf } from "./access.ts";
import type { Done } from "./actions.ts";
import { go } from "./browser.ts";
import {
  AccessError,
  type AgentIdentity,
  type Api,
  type Identity,
  type Listed,
  type OrganizationRole,
  type Principal,
  type Reachable,
  type Rules,
  type Scope,
} from "./contracts.ts";
import { fromOurPage } from "./just-me.ts";
import { explained, type People, type ProjectOptions } from "./people.ts";

export interface Pretend extends People {
  /** Gives its id. */
  organization(name: string, rules?: Partial<Rules>): string;
  /** Somebody new, who is in these organizations from the start. */
  person(name: string, ...organizations: string[]): Pretender;
  /** Signs somebody in once more, as in another browser. Gives the cookie. */
  signIn(person: string): string;
  /** Lets somebody in, or changes their role. */
  join(person: string, organization: string, role?: OrganizationRole): void;
  leave(person: string, organization: string): void;
  /** Ends the account. */
  remove(person: string): void;
  group(name: string, organization: string, ...people: string[]): Principal;
  setRules(organization: string, rules: Partial<Rules>): void;
  /** What happens when somebody opens the link of an invitation. */
  accept(invite: Principal, person: string): void;
  /** Gives the token of an agent that somebody allowed. */
  allow(
    person: string,
    agent?: { name?: string; organization?: string | null; scopes?: readonly Scope[] },
  ): string;
  /** Ends a token. */
  disallow(token: string): void;
  /** Another project that this one could work in. */
  project(name: string, resource: string, scopes?: readonly Scope[]): void;
  /** What happens when somebody allows this project to work in another. */
  letIn(person: string, resource: string, organization?: string | null): void;
  /** What happens when they take that back. */
  takeBack(person: string, resource: string): void;
  /** What agents did, as the project reported it. */
  readonly actions: (Done & { person: string; organization: string | null })[];
  /** Agent Access cannot be reached while this is true. */
  away: boolean;
}

export interface Pretender {
  id: string;
  email: string;
  /** Send it as `cookie` to be this person. */
  cookie: string;
  /** This person as part of an organization, as a share names them. */
  in(organization: string): Principal;
}

interface Account {
  id: string;
  name: string;
  email: string;
  organizations: Map<string, OrganizationRole>;
  signedOutAt: string | null;
}
interface Invitation {
  id: string;
  email: string;
  organization: string;
  about: string;
  acceptedBy: string | null;
}
interface Allowed {
  id: string;
  name: string;
  person: string;
  organization: string | null;
  scopes: Scope[];
}

const COOKIE = "pretend-session";

export function pretendPeople(options: ProjectOptions): Pretend {
  const { path = "/access", resource } = options;
  const origin = new URL(options.origin).origin;
  const accounts = new Map<string, Account>();
  const organizations = new Map<string, { id: string; name: string; rules: Rules }>();
  const groups = new Map<
    string,
    { id: string; name: string; organization: string; people: string[] }
  >();
  const invitations = new Map<string, Invitation>();
  const agents = new Map<string, Allowed>();
  const sessions = new Map<string, string>();
  const others: Omit<Reachable, "allowed">[] = [];
  const letIn = new Map<string, NonNullable<Reachable["allowed"]>>();
  const place = (person: string, resource: string) => `${person} ${resource}`;
  let made = 0;
  const newId = (prefix: string) => `${prefix}_${String(++made).padStart(4, "0")}`;

  const present = (pretend: Pretend) => {
    if (pretend.away)
      throw new AccessError("upstream", "Agent Access cannot be reached. Try again soon.");
  };
  const identityOf = (id: string, within?: { organization: string | null }): Identity | null => {
    const account = accounts.get(id);
    if (!account) return null;
    const mine = [...account.organizations].filter(
      ([organization]) => !within || organization === within.organization,
    );
    const inside = (organization: string) => mine.some(([each]) => each === organization);
    const personal = !within || within.organization === null;
    return {
      person: { id, name: account.name, email: account.email, confirmed: true },
      organizations: mine.map(([organization, role]) => {
        const { name, rules } = organizationAt(organization);
        return { id: organization, name, role, rules };
      }),
      principals: [
        ...(personal ? [`person:${id}` as const] : []),
        ...mine.flatMap(([organization]): Principal[] => [
          `member:${organization}:${id}`,
          `organization:${organization}`,
        ]),
        ...[...groups.values()]
          .filter(({ organization, people }) => inside(organization) && people.includes(id))
          .map((group): Principal => `group:${group.id}`),
        ...(personal ? [...invitations.values()] : [])
          .filter((each) => each.acceptedBy === id)
          .filter((each) => organizationAt(each.organization).rules.shareOutside)
          .map((each): Principal => `invite:${each.id}`),
      ],
      signedOutAt: account.signedOutAt,
    };
  };
  function organizationAt(id: string) {
    const found = organizations.get(id);
    if (!found) throw new AccessError("not_found", "There is no such organization.");
    return found;
  }
  const everybody = (principal: Principal) =>
    [...accounts.values()].flatMap(({ id }) => {
      const identity = identityOf(id);
      return identity?.principals.includes(principal) ? [identity.person] : [];
    });
  const inAll = (count: number) => `${count} ${count === 1 ? "person" : "people"}`;

  function listed(principal: Principal): Listed {
    const [kind = "", first = "", second = ""] = principal.split(":");
    const base = { principal, waiting: false };
    if (kind === "everyone")
      return {
        ...{ ...base, kind, name: "Everyone", detail: "Anyone on the internet" },
        organization: null,
      };
    const detail = inAll(everybody(principal).length);
    const group = kind === "group" && groups.get(first);
    if (group) return { ...base, kind, name: group.name, detail, organization: group.organization };
    const organization = kind === "organization" && organizations.get(first);
    if (organization)
      return { ...base, kind, name: organization.name, detail, organization: first };
    const invite = kind === "invite" && invitations.get(first);
    if (invite) {
      const { acceptedBy, email, organization } = invite;
      const account = accounts.get(acceptedBy ?? "");
      return {
        ...{ principal, kind, waiting: !account, organization },
        ...{ name: account?.name ?? email, detail: account ? email : "Invited" },
      };
    }
    const account = accounts.get(kind === "member" ? second : first);
    const here = account && (kind === "person" || account.organizations.has(first));
    return {
      ...{ ...base, name: account?.name ?? "Removed person" },
      kind: kind === "group" || kind === "organization" || kind === "invite" ? kind : "person",
      detail: here ? account.email : "No longer has access",
      organization: here && kind === "member" ? first : null,
    };
  }

  const directory: {
    [Name in "search" | "describe" | "members" | "invite"]: (
      input: Api[Name]["input"],
    ) => Api[Name]["output"];
  } = {
    search({ person, organization, text }) {
      if (!accounts.get(person)?.organizations.has(organization)) return [];
      const all: Principal[] = [
        `organization:${organization}`,
        ...[...groups.values()]
          .filter((group) => group.organization === organization)
          .map((group): Principal => `group:${group.id}`),
        ...[...accounts.values()]
          .filter((account) => account.organizations.has(organization))
          .map((account): Principal => `member:${organization}:${account.id}`),
      ];
      const wanted = text.trim().toLowerCase();
      return all
        .map(listed)
        .filter(
          ({ kind, name, detail }) =>
            name.toLowerCase().includes(wanted) || (kind === "person" && detail.includes(wanted)),
        )
        .slice(0, 20);
    },
    describe: ({ principals }) => principals.map(listed),
    members: ({ principals, offset = 0 }) =>
      principals.map((principal) => {
        const people = everybody(principal).slice(offset);
        return { principal, people: people.slice(0, 1000), more: people.length > 1000 };
      }),
    invite({ person, organization, about, returnTo, ...given }) {
      const email = given.email.trim().toLowerCase();
      if (!/^\S+@\S+$/.test(email)) throw new AccessError("invalid", "Type an email address.");
      if (!accounts.get(person)?.organizations.has(organization))
        throw new AccessError("forbidden", "You are not in that organization.");
      const colleague = [...accounts.values()].find(
        (account) => account.email === email && account.organizations.has(organization),
      );
      if (colleague) return { listed: listed(`member:${organization}:${colleague.id}`), url: null };
      if (!organizationAt(organization).rules.shareOutside)
        throw new AccessError(
          "forbidden",
          "Your organization does not allow sharing with people outside it. Ask an admin.",
        );
      const before = [...invitations.values()].find(
        (each) =>
          each.email === email && each.organization === organization && each.about === about,
      );
      const id = before?.id ?? newId("inv");
      if (!before) invitations.set(id, { id, email, organization, about, acceptedBy: null });
      const url = before?.acceptedBy ? null : `${returnTo}#accept-${id}`;
      return { listed: listed(`invite:${id}`), url };
    },
  };

  const pretend: Pretend = {
    ...{ kind: "access", credits: null, away: false, actions: [] },
    record: ({ person, organization }, done) =>
      void pretend.actions.push({ ...done, person: person.id, organization }),
    recorded: async () => {},
    organization(name, rules = {}) {
      const id = newId("org");
      organizations.set(id, {
        ...{ id, name },
        rules: { shareOutside: true, sharePublicly: true, ...rules },
      });
      return id;
    },
    person(name, ...organizations) {
      const id = newId("usr");
      const email = `${name.toLowerCase().replaceAll(/\W+/g, ".")}@example.com`;
      accounts.set(id, { id, name, email, organizations: new Map(), signedOutAt: null });
      for (const organization of organizations) pretend.join(id, organization);
      return {
        ...{ id, email, cookie: pretend.signIn(id) },
        in: (organization) => `member:${organization}:${id}`,
      };
    },
    signIn(person) {
      const session = newId("session");
      sessions.set(session, person);
      return `${COOKIE}=${session}`;
    },
    join: (person, organization, role = "member") =>
      void accounts.get(person)?.organizations.set(organizationAt(organization).id, role),
    leave: (person, organization) =>
      void accounts.get(person)?.organizations.delete(organizationAt(organization).id),
    remove: (person) => void accounts.delete(person),
    group(name, organization, ...people) {
      const id = newId("grp");
      groups.set(id, { id, name, organization: organizationAt(organization).id, people });
      return `group:${id}`;
    },
    setRules: (organization, rules) =>
      void Object.assign(organizationAt(organization).rules, rules),
    accept(invite, person) {
      const found = invitations.get(invite.replace("invite:", ""));
      if (!found) throw new AccessError("not_found", "This link no longer works.");
      found.acceptedBy = person;
    },
    allow(person, { name = "Claude", organization, scopes = options.scopes } = {}) {
      const token = newId("token");
      const first = accounts.get(person)?.organizations.keys().next().value ?? null;
      const works = organization === undefined ? first : organization;
      agents.set(token, {
        ...{ id: newId("con"), name, person, organization: works, scopes: [...scopes] },
      });
      return token;
    },
    project: (name, resource, scopes = options.scopes) =>
      void others.push({ name, resource, scopes: [...scopes] }),
    letIn(person, resource, organization = null) {
      const scopes = others.find((each) => each.resource === resource)?.scopes ?? [];
      letIn.set(place(person, resource), { organization, scopes });
    },
    takeBack: (person, resource) => void letIn.delete(place(person, resource)),
    disallow: (token) => void agents.delete(token),

    handle: (request) =>
      explained(async () => {
        const url = new URL(request.url);
        if (`${request.method} ${url.pathname}` !== `POST ${path}/signout`) return null;
        fromOurPage(request, origin);
        sessions.delete(sessionIn(request));
        return go("/", [`${COOKIE}=; Path=/; Max-Age=0`]);
      }),
    async who(request) {
      present(pretend);
      return identityOf(sessions.get(sessionIn(request)) ?? "");
    },
    ask(request) {
      const { pathname, search } = new URL(request.url);
      const to = request.method === "GET" ? pathname + search : "/";
      return go(`${path}/signin?return=${encodeURIComponent(to)}`);
    },
    async agent(request) {
      present(pretend);
      const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
      const allowed = agents.get(token ?? "");
      const identity = allowed && identityOf(allowed.person, allowed);
      if (!identity || (allowed.organization && !identity.organizations.length))
        return Response.json(
          { error: token ? "invalid_token" : "unauthorized" },
          { status: 401, headers: { "www-authenticate": "Bearer" } },
        );
      const { id, name, scopes, organization } = allowed;
      return { ...identity, agent: { id, name }, scopes, organization } satisfies AgentIdentity;
    },
    async identity(person) {
      present(pretend);
      return identityOf(person);
    },
    async rules(organization) {
      present(pretend);
      return { ...organizationAt(organization).rules };
    },
    roleOf: (item, identity) => roleOf(pretend.rules, item, identity),
    call: (async (operation, input) => {
      present(pretend);
      return directory[operation](input);
    }) as Directory["call"],
    passes: {
      async reachable(person) {
        present(pretend);
        return others.map((each) => ({
          ...each,
          allowed: letIn.get(place(person, each.resource)) ?? null,
        }));
      },
      async get(person, resource) {
        present(pretend);
        if (!letIn.has(place(person, resource))) return null;
        const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
        return { token: `pass-of-${person}`, expiresAt };
      },
      page: (resource, returnTo) =>
        `https://access.example.com/agents/allow?${new URLSearchParams({ resource, return: returnTo })}`,
    },
    connecting: async () => ({
      ...{ address: resource, page: "https://access.example.com/agents", key: null },
    }),
  };
  return pretend;
}

const sessionIn = (request: Request) =>
  new RegExp(`(?:^|;\\s*)${COOKIE}=(\\w+)(?:;|$)`).exec(request.headers.get("cookie") ?? "")?.[1] ??
  "";
