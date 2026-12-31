/** What follows from what the directory knows, without asking it again. */
import { SCOPES } from "@agent-access/client";
import { Result } from "effect";
import type { Product, Project } from "./types.ts";

export const onlyScopes = (list: readonly string[]) =>
  SCOPES.filter((scope) => list.includes(scope));

/** Each starts with this, which no client that registered itself has. */
export const PROJECT = "project";
export const isProjectId = (clientId: string) => clientId.startsWith(`${PROJECT}_`);

/** The one whose MCP address this is, or is below: a project can have an address for each workspace. */
export function projectAt(all: readonly Project[], address: string): Project | undefined {
  const url = URL.canParse(address) ? new URL(address) : null;
  const holds = ({ resource }: Project) => {
    if (!url || !resource) return false;
    const { origin, pathname } = new URL(resource);
    return url.origin === origin && `${url.pathname}/`.startsWith(pathname.replace(/\/?$/, "/"));
  };
  return (
    all.find(({ resource }) => resource === address) ??
    all.filter(holds).sort((a, b) => (b.resource?.length ?? 0) - (a.resource?.length ?? 0))[0]
  );
}

export const isProduct = ({ resource, kind }: Project) => resource !== null && kind !== "gateway";

/** How a connection keeps what somebody chose. Personal products are never part of "*". */
export const chosenAs = ({ id, personal }: Product) => (personal ? `private:${id}` : id);
export const isChosen = (targets: readonly string[], product: Product) =>
  targets.includes(chosenAs(product)) || (!product.personal && targets.includes("*"));

/** What somebody checked on a page that lets an app use several products. */
export function chosenProducts(form: URLSearchParams) {
  const org = form.get("organization");
  const suffix = form.has("grouped") ? `.${org}` : "";
  return [
    ...form.getAll(`product${suffix}`).filter((id) => id !== "*"),
    ...(form.get(`allProducts${suffix}`) === "yes" ? ["*"] : []),
  ];
}

export const clientLabel = (name: string | null) =>
  // Control and direction characters could make one name look like another.
  name?.replace(/\p{C}/gu, "").trim().slice(0, 60) || "Unnamed app";

/** The name and the password of Basic auth, or nothing when it is none. */
export const basicOf = (encoded: string): string[] =>
  Result.getOrElse(
    Result.try(() => atob(encoded).split(":")),
    () => [],
  );
