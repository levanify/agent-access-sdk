/** Brings Agent Access to what somebody wants, and changes nothing that is so already. */
import type { ProjectInput, Scope } from "@agent-access/client";
import { Effect } from "effect";
import { SecretNeeded } from "../errors.ts";
import { projectAt, same } from "../projects.ts";
import type { Ensured, Settings } from "../types.ts";
import { type Asking, works } from "./operator.ts";

export interface EnsureOptions {
  /** What the product has now. */
  settings?: Settings | null;
  /** Make a new secret when `settings` do not work, and not fail with `SecretMissing`. */
  replaceSecret?: boolean;
}

export const ensureProject = Effect.fn("ensure.ensureProject")(function* (
  operator: Asking,
  wanted: ProjectInput,
  options: EnsureOptions,
) {
  const { url, projects } = yield* operator.ask("server", {});
  const { settings } = options;
  const known =
    projects.find(({ id }) => id === settings?.AGENT_ACCESS_ID) ??
    projectAt(projects, wanted) ??
    // A server has each handle once, so this is the one that was meant, at another address.
    projects.find(({ handle }) => handle !== undefined && handle === wanted.handle);
  const ensured = (did: Ensured["did"], id: string, secret: string): Ensured => ({
    did,
    settings: { AGENT_ACCESS_URL: url, AGENT_ACCESS_ID: id, AGENT_ACCESS_SECRET: secret },
  });
  if (!known) {
    const { id, secret } = yield* operator.ask("connect", wanted);
    return ensured("connected", id, secret);
  }
  const secret =
    settings?.AGENT_ACCESS_ID === known.id && (yield* works(operator.address, settings))
      ? settings.AGENT_ACCESS_SECRET
      : null;
  if (!secret && !options.replaceSecret) return yield* new SecretNeeded({ project: known });
  const differs = !same(known, wanted);
  if (differs) yield* operator.ask("update", { ...wanted, id: known.id });
  if (secret) return ensured(differs ? "updated" : "nothing", known.id, secret);
  const made = yield* operator.ask("secret", { id: known.id });
  return ensured("replaced its secret", known.id, made.secret);
});

/** By its id, which stays when somebody gives it another name, or else by its name. */
export const ensureOrganization = Effect.fn("ensure.ensureOrganization")(function* (
  operator: Asking,
  wanted: { id?: string; name: string },
) {
  const { organizations } = yield* operator.ask("server", {});
  const found =
    organizations.find(({ id }) => id === wanted.id) ??
    organizations.find(({ name }) => name === wanted.name.trim());
  return found?.id ?? (yield* operator.ask("organization", { name: wanted.name })).id;
});

/** Lets everybody in an organization use exactly these products through Kit, and changes nothing else. */
export const ensurePermits = Effect.fn("ensure.ensurePermits")(function* (
  operator: Asking,
  organization: string,
  wanted: readonly { project: string; scopes: readonly Scope[] }[],
) {
  const { permits = [] } = yield* operator.ask("server", {});
  const principal = `organization:${organization}` as const;
  const now = permits.filter((one) => one.principal === principal);
  const text = (scopes: readonly Scope[]) => [...scopes].sort().join();
  for (const { project, scopes } of wanted) {
    const before = now.find((one) => one.project === project);
    if (before && text(before.scopes) === text(scopes)) continue;
    yield* operator.ask("permit", { project, principal, scopes: [...scopes] });
  }
  for (const { project } of now)
    if (!wanted.some((one) => one.project === project))
      yield* operator.ask("permit", { project, principal, scopes: [] });
});
