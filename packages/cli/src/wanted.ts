/** The project that somebody describes with arguments. */
import {
  PROJECT_KINDS,
  type ProjectInput,
  type ProjectKind,
  SCOPES,
  type Scope,
} from "@agent-access/client";
import { Result } from "effect";
import type { Flags } from "./arguments.ts";
import { type Told, told } from "./errors.ts";
import type { ProductDefaults } from "./products.ts";
import { below } from "./projects.ts";

export function readScopes(text: string): Result.Result<Scope[], Told> {
  const scopes: Scope[] = [];
  for (const one of text.split(",").map((part) => part.trim())) {
    if (!one) continue;
    const scope = SCOPES.find((known) => known === one);
    if (!scope)
      return Result.fail(told(`--scopes is a list of ${SCOPES.join(", ")}, not "${one}".`));
    scopes.push(scope);
  }
  return Result.succeed(scopes);
}
/** `none` takes everything away. */
export const readPermitted = (text: string) =>
  text === "none" ? Result.succeed([]) : readScopes(text);

export function readKind(text: string): Result.Result<ProjectKind, Told> {
  const kind = PROJECT_KINDS.find((known) => known === text);
  return kind
    ? Result.succeed(kind)
    : Result.fail(told(`--kind is one of ${PROJECT_KINDS.join(", ")}, not "${text}".`));
}
export const readAddress = (text: string, what: string): Result.Result<string, Told> =>
  URL.canParse(text)
    ? Result.succeed(text)
    : Result.fail(told(`${what} must be a full address, not "${text}".`));

/** Everything that was given wins over what the product usually has. */
export const describe = (flags: Flags, from: ProductDefaults, handle?: string) =>
  Result.gen(function* () {
    const url = yield* readAddress(flags.url ?? from.url, "--url");
    const agents = flags.agents ?? below(url, from.path);
    const resource = agents === "none" ? null : yield* readAddress(agents, "--agents");
    return {
      name: flags.name ?? from.name,
      url,
      callback: flags.callback ?? below(url, "/access/callback"),
      resource,
      scopes: resource ? (flags.scopes ? yield* readScopes(flags.scopes) : [...from.scopes]) : [],
      kind: flags.kind ? yield* readKind(flags.kind) : from.kind,
      handle: flags.handle ?? handle,
    } satisfies ProjectInput;
  });

/** As it is, with what was given. A new host moves the other two addresses along. */
export const changed = (flags: Flags, before: ProjectInput) =>
  Result.gen(function* () {
    const { name, url, callback, agents, scopes, handle, kind } = flags;
    const moved = function* (address: string) {
      const { pathname, search } = new URL(address);
      return url ? below(yield* readAddress(url, "--url"), pathname + search) : address;
    };
    const resource =
      agents === "none"
        ? null
        : agents !== undefined
          ? yield* readAddress(agents, "--agents")
          : before.resource && (yield* moved(before.resource));
    return {
      name: name ?? before.name,
      url: url ?? before.url,
      callback: callback ?? (yield* moved(before.callback)),
      resource,
      scopes: resource ? (scopes ? yield* readScopes(scopes) : before.scopes) : [],
      ...(kind && { kind: yield* readKind(kind) }),
      ...(handle && { handle }),
    } satisfies ProjectInput;
  });
