/**
 * Stands in for Agent Access in a project's own tests: several people, organizations, groups, agents
 * and invitations, in memory and without a server. It passes the same tests as the real ones. Never
 * for anything that runs, because whoever asks is signed in.
 */
import { DateTime, Effect, Layer } from "effect";
import type {
  AgentIdentity,
  Identity,
  Listed,
  OrganizationRole,
  Principal,
  Reachable,
  Rules,
  Scope,
} from "../api.ts";
import { AccessError } from "../promises.ts";
import type { Done } from "../types.ts";
import { roleIn } from "./access.ts";
import { signInFirst } from "./agents.ts";
import { askToSignIn, bearerOf, fromOurPage, go } from "./browser.ts";
import { Caller, callerOf } from "./caller.ts";
import { type AccessFailure, failureOf, refused } from "./errors.ts";
import {
  explained,
  type Operations,
  PATH,
  People,
  type PeopleShape,
  type Project,
} from "./people.ts";

export interface Pretend extends Controls {
  readonly people: PeopleShape;
  /** For the program that is tested. */
  readonly layer: Layer.Layer<People>;
  /** For an action that is tested alone: it is called by this person, in this organization or in none. */
  readonly calledBy: (person: string, organization?: string | null) => Layer.Layer<Caller>;
  /** The same for the agent that has this token. */
  readonly calledByAgent: (token: string) => Layer.Layer<Caller>;
}

/** What a test does to them. An organization that is not there is a mistake of the test, and is thrown. */
export interface Controls {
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

const NO_ORGANIZATION = "There is no such organization.";
const COOKIE = "pretend-session";

export function pretendPeople(options: Project): Pretend {
  const { path = PATH, resource } = options;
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

  const present: Effect.Effect<void, AccessFailure> = Effect.suspend(() =>
    pretend.away
      ? Effect.fail(failureOf("upstream", "Agent Access cannot be reached. Try again soon."))
      : Effect.void,
  );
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
      organizations: mine.map(([id, role]) => ({ ...organizationAt(id), role })),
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
    if (!found) throw new AccessError("not_found", NO_ORGANIZATION);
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

  const directory: Operations = {
    search: Effect.fnUntraced(function* ({ person, organization, text }) {
      yield* present;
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
    }),
    describe: ({ principals }) => Effect.map(present, () => principals.map(listed)),
    members: ({ principals, offset = 0 }) =>
      Effect.map(present, () =>
        principals.map((principal) => {
          const people = everybody(principal).slice(offset);
          return { principal, people: people.slice(0, 1000), more: people.length > 1000 };
        }),
      ),
    invite: Effect.fnUntraced(function* ({ person, organization, about, returnTo, ...given }) {
      yield* present;
      const email = given.email.trim().toLowerCase();
      if (!/^\S+@\S+$/.test(email)) return yield* refused("invalid", "Type an email address.");
      if (!accounts.get(person)?.organizations.has(organization))
        return yield* refused("forbidden", "You are not in that organization.");
      const colleague = [...accounts.values()].find(
        (account) => account.email === email && account.organizations.has(organization),
      );
      if (colleague) return { listed: listed(`member:${organization}:${colleague.id}`), url: null };
      if (!organizationAt(organization).rules.shareOutside)
        return yield* refused(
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
    }),
  };

  const people: PeopleShape = {
    ...{ kind: "access", scopes: options.scopes, credits: null, recorded: Effect.void },
    record: ({ person, organization }, done) =>
      Effect.sync(() => {
        pretend.actions.push({ ...done, person: person.id, organization });
      }),
    handle: (request) =>
      explained(
        Effect.gen(function* () {
          const url = new URL(request.url);
          if (`${request.method} ${url.pathname}` !== `POST ${path}/signout`) return null;
          yield* fromOurPage(request, origin);
          sessions.delete(sessionIn(request));
          return go("/", [`${COOKIE}=; Path=/; Max-Age=0`]);
        }),
      ),
    who: (request) => Effect.map(present, () => identityOf(sessions.get(sessionIn(request)) ?? "")),
    ask: (request) => askToSignIn(path, request),
    agent: Effect.fnUntraced(function* (request) {
      yield* present;
      const token = bearerOf(request);
      return agentOf(token) ?? (yield* signInFirst(token));
    }),
    identity: (person) => Effect.map(present, () => identityOf(person)),
    rules: Effect.fnUntraced(function* (organization) {
      yield* present;
      const found = organizations.get(organization);
      return found ? { ...found.rules } : yield* refused("not_found", NO_ORGANIZATION);
    }),
    roleOf: (item, identity) => roleIn(people.rules, item, identity),
    call: (operation, input) => directory[operation](input),
    passes: {
      reachable: (person) =>
        Effect.map(present, () =>
          others.map((each) => ({
            ...each,
            allowed: letIn.get(place(person, each.resource)) ?? null,
          })),
        ),
      get: Effect.fnUntraced(function* (person, resource) {
        yield* present;
        if (!letIn.has(place(person, resource))) return null;
        const ends = DateTime.add(yield* DateTime.now, { minutes: 10 });
        return { token: `pass-of-${person}`, expiresAt: DateTime.formatIso(ends) };
      }),
      page: (resource, returnTo) =>
        `https://access.example.com/agents/allow?${new URLSearchParams({ resource, return: returnTo })}`,
    },
    connecting: () =>
      Effect.succeed({ address: resource, page: "https://access.example.com/agents", key: null }),
  };
  function agentOf(token: string | undefined): AgentIdentity | null {
    const allowed = agents.get(token ?? "");
    const identity = allowed && identityOf(allowed.person, allowed);
    if (!identity || (allowed.organization && !identity.organizations.length)) return null;
    const { id, name, scopes, organization } = allowed;
    return { ...identity, agent: { id, name }, scopes, organization };
  }

  const pretend: Pretend = {
    ...{ people, away: false, actions: [] },
    layer: Layer.succeed(People, people),
    calledBy(person, organization = null) {
      const identity = identityOf(person);
      if (!identity) throw new AccessError("not_found", "There is no such person.");
      const { scopes } = options;
      return Layer.succeed(Caller, callerOf(identity, { scopes, organization }));
    },
    calledByAgent(token) {
      const identity = agentOf(token);
      if (!identity) throw new AccessError("not_found", "There is no such agent.");
      const { scopes, organization } = identity;
      return Layer.succeed(Caller, callerOf(identity, { scopes, organization }));
    },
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
  };
  return pretend;
}

const sessionIn = (request: Request) =>
  new RegExp(`(?:^|;\\s*)${COOKIE}=(\\w+)(?:;|$)`).exec(request.headers.get("cookie") ?? "")?.[1] ??
  "";
