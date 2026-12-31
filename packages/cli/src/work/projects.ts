/** What can be done with a project that is connected. */
import { Console, Effect } from "effect";
import type { Task } from "../arguments.ts";
import { told } from "../errors.ts";
import { changed } from "../wanted.ts";
import { find, hand, open, sure } from "./shared.ts";

export const list = Effect.fn("list")(function* (task: Task) {
  const operator = yield* open(task);
  const { projects, url } = yield* operator.ask("server", {});
  if (!projects.length) yield* Console.log(`Nothing is connected to ${url} yet.`);
  for (const { id, name, url: address, resource, scopes, handle, kind, standard } of projects) {
    const agents = `agents: ${scopes.join(", ")} at ${resource}`;
    const forNew = standard ? `\n  every new organization: ${standard.join(", ")}` : "";
    const inKit =
      kind === "gateway"
        ? "the gateway"
        : `in Agent Kit: ${handle ?? "not permitted yet"}${kind === "personal" ? ", personal" : ""}`;
    yield* Console.log(
      `${name}\n  ${address}\n  ${resource ? `${agents}\n  ${inKit}${forNew}` : "not for agents"}\n  ${id}`,
    );
  }
});

export const update = Effect.fn("update")(function* (task: Task) {
  const operator = yield* open(task);
  const { id, ...before } = yield* find(operator, task);
  const { name, url, callback, agents, scopes, handle, kind } = task.flags;
  if ([name, url, callback, agents, scopes, handle, kind].every((one) => one === undefined))
    return yield* told(
      "Say what to change: --name, --url, --callback, --agents, --scopes, --handle or --kind.",
    );
  const wanted = yield* Effect.fromResult(changed(task.flags, before));
  if (before.resource && wanted.resource !== before.resource) {
    const question = `Agents reach ${before.name} at ${before.resource} now, and have to connect again.`;
    if (!(yield* sure(task, `${question} Go on?`))) return;
  }
  yield* operator.ask("update", { id, ...wanted });
  yield* Console.log(`${wanted.name} is changed. Its secret is the same.`);
});

export const newSecret = Effect.fn("newSecret")(function* (task: Task) {
  const operator = yield* open(task);
  const { id, name } = yield* find(operator, task);
  if (!(yield* sure(task, `${name} stops working until it has the new secret. Go on?`))) return;
  const { url } = yield* operator.ask("server", {});
  const { secret } = yield* operator.ask("secret", { id });
  yield* Console.log(`${name} has a new secret.`);
  yield* hand(task, {
    ...{ AGENT_ACCESS_URL: url, AGENT_ACCESS_ID: id, AGENT_ACCESS_SECRET: secret },
  });
});

export const disconnect = Effect.fn("disconnect")(function* (task: Task) {
  const operator = yield* open(task);
  const { id, name } = yield* find(operator, task);
  const question = `Nobody can sign in to ${name} any more, and all agents connected to it stop.`;
  if (!(yield* sure(task, `${question} Go on?`))) return;
  yield* operator.ask("disconnect", { id });
  yield* Console.log(`${name} is disconnected.`);
});
