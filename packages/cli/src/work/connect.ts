/** `agent-access connect` */
import type { Scope } from "@agent-access/client";
import { Console, Effect } from "effect";
import type { Flags, Task } from "../arguments.ts";
import { told } from "../errors.ts";
import * as questions from "../parts/questions.ts";
import { KIT_GATEWAY, PRODUCTS, type ProductDefaults, productOf } from "../products.ts";
import { below, projectAt } from "../projects.ts";
import { describe } from "../wanted.ts";
import { hand, open } from "./shared.ts";

export const connect = Effect.fn("connect")(function* (task: Task) {
  const wanted = yield* whatToConnect(task);
  const operator = yield* open(task);
  const { projects, url } = yield* operator.ask("server", {});
  const known = projectAt(projects, wanted);
  if (known && known.resource === (wanted.resource && new URL(wanted.resource).href))
    return yield* told(
      `${known.name} is connected already, at ${known.url}\n` +
        `If its secret was lost: agent-access new-secret ${known.id}`,
    );
  const { id, secret } = yield* operator.ask("connect", wanted);
  yield* Console.log(`${wanted.name} is connected.`);
  yield* hand(task, {
    ...{ AGENT_ACCESS_URL: url, AGENT_ACCESS_ID: id, AGENT_ACCESS_SECRET: secret },
  });
});

const whatToConnect = Effect.fnUntraced(function* ({ named, flags, isAsking }: Task) {
  let product = named === undefined ? undefined : productOf(named);
  if (named !== undefined && !product && !flags.url && !isAsking)
    return yield* told(
      `"${named}" is not a product of Agent Kit. For an app of your own, add --url.`,
    );
  if (named === undefined && !flags.url) {
    if (!isAsking) return yield* told("Say what to connect: a product, or --name and --url.");
    product = productOf(
      yield* questions.choice("What do you want to connect?", [
        { value: "kit", label: KIT_GATEWAY.name },
        ...Object.entries(PRODUCTS).map(([value, { name }]) => ({ value, label: name })),
        { value: "", label: "An app of my own" },
      ]),
    );
  }
  if (product) return yield* aProduct(product, flags, isAsking);
  // With a name, `name` is what people see, unless --name says something else.
  const given = named ? { ...flags, name: flags.name ?? named } : flags;
  const all = isAsking ? yield* askForApp(given) : given;
  if (!all.name) return yield* told("Add --name, which people see when they sign in.");
  return yield* Effect.fromResult(
    describe(all, {
      ...{ name: all.name, url: "", path: "/mcp", kind: "work" },
      scopes: ["read", "write"],
    }),
  );
});

const aProduct = Effect.fnUntraced(function* (
  product: ProductDefaults,
  flags: Flags,
  isAsking: boolean,
) {
  const asked =
    flags.url || !isAsking
      ? {}
      : {
          url: yield* questions.address(`Where do people open ${product.name}?`, {
            initialValue: product.url,
          }),
        };
  const [handle] = Object.entries(PRODUCTS).find(([, one]) => one === product) ?? [];
  return yield* Effect.fromResult(describe({ ...flags, ...asked }, product, handle));
});

const MAY: { value: Scope; label: string }[] = [
  { value: "read", label: "Read" },
  { value: "write", label: "Change things" },
  { value: "publish", label: "Publish to the internet" },
];
/** Asks for what was not given. */
const askForApp = Effect.fnUntraced(function* (flags: Flags) {
  const name = flags.name ?? (yield* questions.word("What is it called?"));
  const url =
    flags.url ??
    (yield* questions.address("Where do people open it?", {
      placeholder: "https://boards.example.com",
    }));
  if (flags.agents !== undefined || flags.scopes !== undefined) return { ...flags, name, url };
  const scopes = yield* questions.several(
    "What may agents be allowed to do in it? Choose nothing if they cannot use it.",
    MAY,
    ["read", "write"],
  );
  const agents = scopes.length
    ? yield* questions.address("Where do agents reach it?", { initialValue: below(url, "/mcp") })
    : "none";
  return { ...flags, name, url, agents, scopes: scopes.join(",") };
});
