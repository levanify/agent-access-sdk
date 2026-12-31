/** What several commands do: reach the server, find a project, ask before something stops. */
import { resolve } from "node:path";
import { Console, Effect } from "effect";
import { serverOf } from "../address.ts";
import type { Task } from "../arguments.ts";
import { only, settingsText } from "../env.ts";
import { told } from "../errors.ts";
import { writeEnv } from "../parts/file.ts";
import { type Asking, operatorAt } from "../parts/operator.ts";
import * as questions from "../parts/questions.ts";
import { productOf } from "../products.ts";
import { below, projectAt } from "../projects.ts";
import type { Settings } from "../types.ts";

const USUAL = "http://localhost:8788";

export const open = Effect.fn("open")(function* ({ flags, env, isAsking }: Task) {
  const { AGENT_ACCESS_URL, AGENT_ACCESS_OWNER_KEY, OWNER_KEY, PORT } = env;
  // Beside the server itself, such as in its container, there is nothing to ask.
  const here = OWNER_KEY && `http://localhost:${PORT || 8788}`;
  let url = flags.server ?? (AGENT_ACCESS_URL || here);
  if (!url && isAsking)
    url = yield* questions.address("Where is Agent Access?", { initialValue: USUAL });
  const server = yield* Effect.fromResult(serverOf(url ?? USUAL));
  let ownerKey = AGENT_ACCESS_OWNER_KEY || OWNER_KEY;
  if (!ownerKey && isAsking)
    ownerKey = yield* questions.secret(
      "Its owner key (what you set as OWNER_KEY, or what was printed when it started)",
    );
  if (!ownerKey) return yield* told("Set AGENT_ACCESS_OWNER_KEY to the owner key of Agent Access.");
  const given = { ownerKey: ownerKey.trim() };
  const operator = operatorAt(server, () => given);
  const { operator: person, url: known } = yield* operator.ask("server", {});
  if (!person) {
    if (!isAsking)
      return yield* told(
        `Nobody runs this server yet. Sign in at ${known} with the owner key first.`,
      );
    yield* questions.tell("Nobody runs this server yet. That will be you.");
    const name = yield* questions.word("Your name");
    const email = yield* questions.word("Your email address");
    yield* operator.ask("begin", { name, email });
  }
  return operator;
});

export const find = Effect.fn("find")(function* (operator: Asking, { named, isAsking }: Task) {
  const { projects } = yield* operator.ask("server", {});
  if (named === undefined && isAsking && projects.length)
    return yield* questions.choice(
      "Which one?",
      projects.map((value) => ({ value, label: value.name, hint: value.url })),
    );
  if (named === undefined) return yield* told("Say which project. `agent-access list` has them.");
  const text = named.toLowerCase();
  const found = projects.filter((one) => one.id === named || one.name.toLowerCase() === text);
  if (found.length > 1)
    return yield* told(
      `${found.length} projects are called ${named}. Use an id: \`agent-access list\`.`,
    );
  // Somebody may have given it another name.
  const product = productOf(named);
  const usual = product && {
    ...{ url: product.url, resource: below(product.url, product.path) },
  };
  const one = found[0] ?? (usual && projectAt(projects, usual));
  return one ?? (yield* told(`No project is called ${named}. \`agent-access list\` has them all.`));
});

export const sure = Effect.fn("sure")(function* ({ flags, isAsking }: Task, question: string) {
  if (flags.yes) return true;
  if (!isAsking) return yield* told(`${question} Add --yes if you are sure.`);
  return yield* questions.yes(question);
});

/** Gives the settings of a project to whoever connected it. */
export const hand = Effect.fn("hand")(function* ({ flags, isShown }: Task, settings: Settings) {
  if (flags.out) {
    yield* writeEnv(resolve(flags.out), only(settings));
    yield* Console.log(
      `Its settings are in ${flags.out}. Keep that file out of Git, and start it again.`,
    );
    return;
  }
  // The secret on its own lines, so that it can be piped to a file.
  if (isShown) yield* Console.log("Give it these settings. The secret is not shown again:\n");
  yield* Console.log(settingsText(settings));
});
