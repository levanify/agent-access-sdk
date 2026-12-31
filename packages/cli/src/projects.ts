/** Which project is meant, and whether it is as somebody wants it. */
import type { ConnectedProject, ProjectInput } from "@agent-access/client";

const full = (address: string | null) =>
  address && URL.canParse(address) ? new URL(address).href : address;
const plain = ({ name, url, callback, resource, scopes }: ProjectInput) =>
  JSON.stringify([name, full(url), full(callback), full(resource), [...scopes].sort()]);
/** Left out means: as it is. */
export const same = (known: ProjectInput, wanted: ProjectInput): boolean =>
  plain(known) === plain(wanted) &&
  (wanted.kind ?? known.kind) === known.kind &&
  (wanted.handle ?? known.handle) === known.handle;

/** The one with this address for agents, or else for people. */
export const projectAt = (
  projects: readonly ConnectedProject[],
  { url, resource }: Pick<ProjectInput, "url" | "resource">,
): ConnectedProject | undefined =>
  projects.find((one) => resource !== null && full(one.resource) === full(resource)) ??
  projects.find((one) => full(one.url) === full(url));

/** Another page of the same host. */
export const below = (url: string, path: string): string =>
  new URL(path, `${new URL(url).origin}/`).href;
