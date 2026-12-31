/** Every function for programs without Effect. */
import {
  AccessError,
  type ConnectedProject,
  type ProjectInput,
  type Scope,
} from "@agent-access/client";
import { AccessRefused, AccessUnreachable } from "@agent-access/client/effect";
import { Cause, Effect, Exit } from "effect";
import { serverOf } from "./address.ts";
import type { Task } from "./arguments.ts";
import { only, settingsIn } from "./env.ts";
import { failed, SecretNeeded, SystemFailed } from "./errors.ts";
import * as ensure from "./parts/ensure.ts";
import * as file from "./parts/file.ts";
import { type Asking, operatorAt } from "./parts/operator.ts";
import type { Ensured, Operator, Settings } from "./types.ts";
import { run } from "./work/run.ts";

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

const errorOf = (failure: unknown): unknown => {
  if (failure instanceof SystemFailed) return failure.cause;
  if (failure instanceof SecretNeeded) return new SecretMissing(failure.project);
  if (failure instanceof AccessRefused || failure instanceof AccessUnreachable)
    return new AccessError(failure.code, failure.message);
  return failure;
};
const start = <A, E>(work: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromiseExit(work).then((exit) =>
    Exit.isSuccess(exit) ? exit.value : Promise.reject(errorOf(Cause.squash(exit.cause))),
  );
function now<A, E>(work: Effect.Effect<A, E>): A {
  const exit = Effect.runSyncExit(work);
  if (Exit.isSuccess(exit)) return exit.value;
  throw errorOf(Cause.squash(exit.cause));
}

/** The owner key goes with each request, so it never leaves this computer without encryption. */
export const readServer = (text: string): string => now(Effect.fromResult(serverOf(text)));

export function connectOperator(to: {
  url: string;
  ownerKey: string;
  fetch?: typeof fetch;
}): Operator {
  const { address, ask } = operatorAt(readServer(to.url), () => to);
  return { address, call: (operation, input) => start(ask(operation, input)) };
}
/** Whatever it fails with comes out as it was. */
const asking = (operator: Operator): Asking => ({
  address: operator.address,
  ask: (operation, input) =>
    Effect.tryPromise({
      try: () => Promise.resolve(operator.call(operation, input)),
      catch: failed,
    }),
});

export const ensureProject = (
  operator: Operator,
  wanted: ProjectInput,
  options: ensure.EnsureOptions = {},
): Promise<Ensured> => start(ensure.ensureProject(asking(operator), wanted, options));

/** By its id, which stays when somebody gives it another name, or else by its name. */
export const ensureOrganization = (
  operator: Operator,
  wanted: { id?: string; name: string },
): Promise<string> => start(ensure.ensureOrganization(asking(operator), wanted));

/** Lets everybody in an organization use exactly these products through Kit, and changes nothing else. */
export const ensurePermits = (
  operator: Operator,
  organization: string,
  wanted: readonly { project: string; scopes: readonly Scope[] }[],
): Promise<void> => start(ensure.ensurePermits(asking(operator), organization, wanted));

/** Empty when there is no such file. */
export const readEnv = (path: string): Record<string, string> => now(file.readEnv(path));
/** Everything else in the file stays. Only this user can read it, because it holds secrets. */
export const writeEnv = (path: string, values: Record<string, string>): void =>
  now(file.writeEnv(path, values));
/** Null when one of the three is missing. */
export const readSettings = (path: string): Settings | null => settingsIn(readEnv(path));
export const writeSettings = (path: string, settings: Settings): void =>
  writeEnv(path, only(settings));

/** For `main.ts`: runs what somebody typed, and gives the exit code. */
export const runCommand = (task: Task): Promise<number> => start(run(task));
