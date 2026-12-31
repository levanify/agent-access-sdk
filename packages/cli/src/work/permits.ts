/** Which organizations may use a project through Agent Kit. */
import type { Principal } from "@agent-access/client";
import { Console, Effect } from "effect";
import type { Task } from "../arguments.ts";
import { told } from "../errors.ts";
import { readPermitted } from "../wanted.ts";
import { find, open } from "./shared.ts";

const isPrincipal = (to: string): to is Principal => /^(group|member):/.test(to);

export const permit = Effect.fn("permit")(function* (task: Task) {
  const { to } = task.flags;
  if (to === undefined || task.flags.scopes === undefined)
    return yield* told(
      'Say who and what: --to "Acme" --scopes read,write. With --scopes none it ends.',
    );
  const operator = yield* open(task);
  const project = yield* find(operator, task);
  const { organizations } = yield* operator.ask("server", {});
  const organization = organizations.find(({ id, name }) => id === to || name === to);
  const principal = organization
    ? (`organization:${organization.id}` as const)
    : isPrincipal(to)
      ? to
      : yield* told(`There is no organization called ${to}.`);
  const scopes = yield* Effect.fromResult(readPermitted(task.flags.scopes));
  yield* operator.ask("permit", { project: project.id, principal, scopes });
  yield* Console.log(
    scopes.length
      ? `${to} may use ${project.name} through Agent Kit: ${scopes.join(", ")}.`
      : `${to} may not use ${project.name} through Agent Kit any more.`,
  );
});

export const standard = Effect.fn("standard")(function* (task: Task) {
  if (task.flags.scopes === undefined)
    return yield* told("Say what agents may do: --scopes read,write. With --scopes none it ends.");
  const { existing = false } = task.flags;
  const operator = yield* open(task);
  const project = yield* find(operator, task);
  const scopes = yield* Effect.fromResult(readPermitted(task.flags.scopes));
  yield* operator.ask("standard", { project: project.id, scopes, existing });
  yield* Console.log(
    scopes.length
      ? `Every new organization${existing ? ", and each there is," : ""} may use ${project.name} through Agent Kit: ${scopes.join(", ")}.`
      : `New organizations do not get ${project.name} any more. Those that have it keep it.`,
  );
});
