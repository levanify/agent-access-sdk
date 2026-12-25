/** Brings Agent Access to what somebody wants, and changes nothing that is so already. */
import type { ConnectedProject, ProjectInput } from "@agent-access/client";
import type { Operator } from "./operator.ts";
import type { Settings } from "./settings.ts";

/** It is connected, and nobody here has its secret. A new one would stop whoever uses the one it has. */
export class SecretMissing extends Error {
  override name = "SecretMissing";
  readonly project: ConnectedProject;
  constructor(project: ConnectedProject) {
    super(
      `${project.name} is connected already, and its secret is not here. With a new secret, the one before stops working.`,
    );
    this.project = project;
  }
}

export interface Ensured {
  did: "connected" | "updated" | "replaced its secret" | "nothing";
  settings: Settings;
}

const full = (address: string | null) =>
  address && URL.canParse(address) ? new URL(address).href : address;
const plain = ({ name, url, callback, resource, scopes }: ProjectInput) =>
  JSON.stringify([name, full(url), full(callback), full(resource), [...scopes].sort()]);

/** The one with this address for agents, or else for people. */
export const projectAt = (
  projects: readonly ConnectedProject[],
  { url, resource }: Pick<ProjectInput, "url" | "resource">,
): ConnectedProject | undefined =>
  projects.find((one) => resource !== null && full(one.resource) === full(resource)) ??
  projects.find((one) => full(one.url) === full(url));

export async function ensureProject(
  operator: Operator,
  wanted: ProjectInput,
  options: {
    /** What the product has now. */
    settings?: Settings | null;
    /** Make a new secret when `settings` do not work, and not fail with `SecretMissing`. */
    replaceSecret?: boolean;
  } = {},
): Promise<Ensured> {
  const { url, projects } = await operator.call("server", {});
  const { settings } = options;
  const known =
    projects.find(({ id }) => id === settings?.AGENT_ACCESS_ID) ?? projectAt(projects, wanted);
  const settingsOf = (id: string, secret: string): Settings => ({
    ...{ AGENT_ACCESS_URL: url, AGENT_ACCESS_ID: id, AGENT_ACCESS_SECRET: secret },
  });
  if (!known) {
    const { id, secret } = await operator.call("connect", wanted);
    return { did: "connected", settings: settingsOf(id, secret) };
  }
  const secret =
    settings?.AGENT_ACCESS_ID === known.id && (await works(operator.address, settings))
      ? settings.AGENT_ACCESS_SECRET
      : null;
  if (!secret && !options.replaceSecret) throw new SecretMissing(known);
  const differs = plain(known) !== plain(wanted);
  if (differs) await operator.call("update", { ...wanted, id: known.id });
  if (secret)
    return { did: differs ? "updated" : "nothing", settings: settingsOf(known.id, secret) };
  const made = await operator.call("secret", { id: known.id });
  return { did: "replaced its secret", settings: settingsOf(known.id, made.secret) };
}

async function works(address: string, settings: Settings): Promise<boolean> {
  const { AGENT_ACCESS_ID: id, AGENT_ACCESS_SECRET: secret } = settings;
  const response = await fetch(`${address}/v1/describe`, {
    method: "POST",
    headers: { authorization: `Basic ${btoa(`${id}:${secret}`)}` },
    body: JSON.stringify({ principals: [] }),
    signal: AbortSignal.timeout(20_000),
  });
  if (response.ok || response.status === 401) return response.ok;
  throw new Error(`Agent Access answered ${response.status} when it was asked about a secret.`);
}

/** By its id, which stays when somebody gives it another name, or else by its name. */
export async function ensureOrganization(
  operator: Operator,
  wanted: { id?: string; name: string },
): Promise<string> {
  const { organizations } = await operator.call("server", {});
  const found =
    organizations.find(({ id }) => id === wanted.id) ??
    organizations.find(({ name }) => name === wanted.name.trim());
  return found?.id ?? (await operator.call("organization", { name: wanted.name })).id;
}
