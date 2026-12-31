#!/usr/bin/env node
/** `agent-access`: connects products to Agent Access, and looks after their secrets. */
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  AccessError,
  type ConnectedProject,
  PROJECT_KINDS,
  type Principal,
  type ProjectInput,
  type ProjectKind,
  SCOPES,
  type Scope,
} from "@agent-access/client";
import * as ask from "@clack/prompts";
import { type Command, usage } from "./commands.ts";
import { projectAt } from "./ensure.ts";
import { connectOperator, type Operator, readServer } from "./operator.ts";
import { KIT_GATEWAY, PRODUCTS, type ProductDefaults } from "./products.ts";
import { type Settings, settingsText, writeSettings } from "./settings.ts";

const HELP = `Connects products to Agent Access.

${usage()}

Products: kit, ${Object.keys(PRODUCTS).join(", ")}.
A project is named by its product, its name or its id.

  --server <address>    Agent Access. Otherwise AGENT_ACCESS_URL, or http://localhost:8788
  --out <file>          put the settings there, such as .env, and not on the screen
  --name <name>         what people call it
  --url <address>       where people open it, such as https://boards.example.com
  --callback <address>  where it takes people back to. Otherwise its address with /access/callback
  --agents <address>    where agents reach it. Otherwise its address with /mcp, or "none"
  --scopes <list>       what agents may be allowed: ${SCOPES.join(",")}
  --handle <word>       what the names of its tools begin with in Agent Kit
  --kind <kind>         ${PROJECT_KINDS.join(", ")}. Otherwise work
  --to <who>            for permit: the name of an organization, or group:<id>
  --existing            for standard: also the organizations there are already
  --yes                 do not ask before something is stopped

It asks for the owner key. For scripts, set AGENT_ACCESS_OWNER_KEY.`;

class Stop extends Error {}
const isAsking = Boolean(process.stdin.isTTY && process.stdout.isTTY);

/** Leaves when somebody presses Escape or Ctrl+C. */
async function given<Value>(question: Promise<Value>): Promise<Exclude<Value, symbol>> {
  const answer = await question;
  if (typeof answer !== "symbol") return answer as Exclude<Value, symbol>;
  ask.cancel("Stopped.");
  process.exit(130);
}
const needed = (value: string | undefined) => (value?.trim() ? undefined : "This is needed.");
const checked = (value: string | undefined) => {
  try {
    readServer(value ?? "");
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
};

const { values, positionals } = readArguments();
function readArguments() {
  const text = { type: "string" } as const;
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        ...{ server: text, out: text, name: text, url: text, callback: text, agents: text },
        ...{
          scopes: text,
          handle: text,
          kind: text,
          to: text,
          existing: { type: "boolean" },
          yes: { type: "boolean" },
          help: { type: "boolean", short: "h" },
        },
      },
    });
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${HELP}`);
    process.exit(2);
  }
}

async function open(): Promise<Operator> {
  const { AGENT_ACCESS_URL, AGENT_ACCESS_OWNER_KEY, OWNER_KEY, PORT } = process.env;
  // Beside the server itself, such as in its container, there is nothing to ask.
  const here = OWNER_KEY && `http://localhost:${PORT || 8788}`;
  let url = values.server ?? (AGENT_ACCESS_URL || here);
  if (!url && isAsking)
    url = await given(
      ask.text({
        message: "Where is Agent Access?",
        initialValue: "http://localhost:8788",
        validate: checked,
      }),
    );
  const server = readServer(url ?? "http://localhost:8788");
  let ownerKey = AGENT_ACCESS_OWNER_KEY || OWNER_KEY;
  if (!ownerKey && isAsking)
    ownerKey = await given(
      ask.password({
        message: "Its owner key (what you set as OWNER_KEY, or what was printed when it started)",
        validate: needed,
      }),
    );
  if (!ownerKey) throw new Stop("Set AGENT_ACCESS_OWNER_KEY to the owner key of Agent Access.");
  const operator = connectOperator({ url: server, ownerKey: ownerKey.trim() });
  const { operator: person, url: known } = await operator.call("server", {});
  if (!person) {
    if (!isAsking)
      throw new Stop(`Nobody runs this server yet. Sign in at ${known} with the owner key first.`);
    ask.log.info("Nobody runs this server yet. That will be you.");
    const name = await given(ask.text({ message: "Your name", validate: needed }));
    const email = await given(ask.text({ message: "Your email address", validate: needed }));
    await operator.call("begin", { name, email });
  }
  return operator;
}

const readScopes = (text: string): Scope[] =>
  text
    .split(",")
    .map((one) => one.trim())
    .filter(Boolean)
    .map((one) => {
      const scope = SCOPES.find((known) => known === one);
      if (!scope) throw new Stop(`--scopes is a list of ${SCOPES.join(", ")}, not "${one}".`);
      return scope;
    });
const readKind = (text: string): ProjectKind => {
  const kind = PROJECT_KINDS.find((known) => known === text);
  if (!kind) throw new Stop(`--kind is one of ${PROJECT_KINDS.join(", ")}, not "${text}".`);
  return kind;
};
const below = (url: string, path: string) => new URL(path, `${new URL(url).origin}/`).href;
function readAddress(text: string, what: string): string {
  if (!URL.canParse(text)) throw new Stop(`${what} must be a full address, not "${text}".`);
  return text;
}

/** Everything that was given wins over what the product usually has. */
function describe(from: ProductDefaults, handle?: string): ProjectInput {
  const url = readAddress(values.url ?? from.url, "--url");
  const agents = values.agents ?? below(url, from.path);
  const resource = agents === "none" ? null : readAddress(agents, "--agents");
  return {
    name: values.name ?? from.name,
    url,
    callback: values.callback ?? below(url, "/access/callback"),
    resource,
    scopes: resource ? (values.scopes ? readScopes(values.scopes) : [...from.scopes]) : [],
    kind: values.kind ? readKind(values.kind) : from.kind,
    handle: values.handle ?? handle,
  };
}

const productOf = (text: string): ProductDefaults | undefined =>
  text.toLowerCase() === "kit"
    ? KIT_GATEWAY
    : Object.hasOwn(PRODUCTS, text.toLowerCase())
      ? PRODUCTS[text.toLowerCase() as keyof typeof PRODUCTS]
      : undefined;

async function whatToConnect(named: string | undefined): Promise<ProjectInput> {
  let product = named === undefined ? undefined : productOf(named);
  if (named !== undefined && !product && !values.url && !isAsking)
    throw new Stop(`"${named}" is not a product of Agent Kit. For an app of your own, add --url.`);
  if (named === undefined && !values.url) {
    if (!isAsking) throw new Stop("Say what to connect: a product, or --name and --url.");
    const chosen = await given(
      ask.select({
        message: "What do you want to connect?",
        options: [
          { value: "kit", label: KIT_GATEWAY.name },
          ...Object.entries(PRODUCTS).map(([value, { name }]) => ({ value, label: name })),
          { value: "", label: "An app of my own" },
        ],
      }),
    );
    product = productOf(chosen);
  }
  if (product) {
    if (!values.url && isAsking)
      values.url = await given(
        ask.text({
          message: `Where do people open ${product.name}?`,
          initialValue: product.url,
          validate: checked,
        }),
      );
    const [handle] = Object.entries(PRODUCTS).find(([, one]) => one === product) ?? [];
    return describe(product, handle);
  }
  if (named) values.name ??= named;
  if (isAsking) {
    values.name ??= await given(ask.text({ message: "What is it called?", validate: needed }));
    const url =
      values.url ??
      (await given(
        ask.text({
          message: "Where do people open it?",
          placeholder: "https://boards.example.com",
          validate: checked,
        }),
      ));
    values.url = url;
    if (values.agents === undefined && values.scopes === undefined) {
      const scopes = await given(
        ask.multiselect({
          message: "What may agents be allowed to do in it? Choose nothing if they cannot use it.",
          options: [
            { value: "read" as Scope, label: "Read" },
            { value: "write" as Scope, label: "Change things" },
            { value: "publish" as Scope, label: "Publish to the internet" },
          ],
          initialValues: ["read", "write"] as Scope[],
          required: false,
        }),
      );
      values.scopes = scopes.join(",");
      values.agents = scopes.length
        ? await given(
            ask.text({
              message: "Where do agents reach it?",
              initialValue: below(url, "/mcp"),
              validate: checked,
            }),
          )
        : "none";
    }
  }
  if (!values.name) throw new Stop("Add --name, which people see when they sign in.");
  return describe({
    ...{ name: values.name, url: "", path: "/mcp", kind: "work" },
    scopes: ["read", "write"],
  });
}

function hand(settings: Settings): void {
  if (values.out) {
    writeSettings(resolve(values.out), settings);
    console.log(
      `Its settings are in ${values.out}. Keep that file out of Git, and start it again.`,
    );
    return;
  }
  // The secret on its own lines, so that it can be piped to a file.
  if (process.stdout.isTTY) console.log("Give it these settings. The secret is not shown again:\n");
  console.log(settingsText(settings));
}

async function find(operator: Operator, named: string | undefined): Promise<ConnectedProject> {
  const { projects } = await operator.call("server", {});
  if (named === undefined && isAsking && projects.length)
    return given(
      ask.select({
        message: "Which one?",
        options: projects.map((value) => ({ value, label: value.name, hint: value.url })),
      }),
    );
  if (named === undefined) throw new Stop("Say which project. `agent-access list` has them.");
  const text = named.toLowerCase();
  const found = projects.filter((one) => one.id === named || one.name.toLowerCase() === text);
  if (found.length > 1)
    throw new Stop(
      `${found.length} projects are called ${named}. Use an id: \`agent-access list\`.`,
    );
  // Somebody may have given it another name.
  const product = productOf(named);
  const usual = product && {
    ...{ url: product.url, resource: below(product.url, product.path) },
  };
  const one = found[0] ?? (usual && projectAt(projects, usual));
  if (!one) throw new Stop(`No project is called ${named}. \`agent-access list\` has them all.`);
  return one;
}

async function sure(question: string): Promise<boolean> {
  if (values.yes) return true;
  if (!isAsking) throw new Stop(`${question} Add --yes if you are sure.`);
  return given(ask.confirm({ message: question, initialValue: false }));
}

const RUN: Record<Command, (named: string | undefined) => Promise<void>> = {
  async connect(named) {
    const wanted = await whatToConnect(named);
    const operator = await open();
    const { projects, url } = await operator.call("server", {});
    const known = projectAt(projects, wanted);
    if (known && known.resource === (wanted.resource && new URL(wanted.resource).href))
      throw new Stop(
        `${known.name} is connected already, at ${known.url}\n` +
          `If its secret was lost: agent-access new-secret ${known.id}`,
      );
    const { id, secret } = await operator.call("connect", wanted);
    console.log(`${wanted.name} is connected.`);
    hand({ AGENT_ACCESS_URL: url, AGENT_ACCESS_ID: id, AGENT_ACCESS_SECRET: secret });
  },
  async list() {
    const { projects, url } = await (await open()).call("server", {});
    if (!projects.length) console.log(`Nothing is connected to ${url} yet.`);
    for (const { id, name, url: address, resource, scopes, handle, kind, standard } of projects) {
      const agents = `agents: ${scopes.join(", ")} at ${resource}`;
      const forNew = standard ? `\n  every new organization: ${standard.join(", ")}` : "";
      const inKit =
        kind === "gateway"
          ? "the gateway"
          : `in Agent Kit: ${handle ?? "not permitted yet"}${kind === "personal" ? ", personal" : ""}`;
      console.log(
        `${name}\n  ${address}\n  ${resource ? `${agents}\n  ${inKit}${forNew}` : "not for agents"}\n  ${id}`,
      );
    }
  },
  async update(named) {
    const operator = await open();
    const { id, ...before } = await find(operator, named);
    const { name, url, callback, agents, scopes, handle, kind } = values;
    if ([name, url, callback, agents, scopes, handle, kind].every((one) => one === undefined))
      throw new Stop(
        "Say what to change: --name, --url, --callback, --agents, --scopes, --handle or --kind.",
      );
    // A new host moves the other two addresses along.
    const moved = (address: string) => {
      const { pathname, search } = new URL(address);
      return url ? below(readAddress(url, "--url"), pathname + search) : address;
    };
    const resource =
      agents === "none"
        ? null
        : agents !== undefined
          ? readAddress(agents, "--agents")
          : before.resource && moved(before.resource);
    const wanted: ProjectInput = {
      name: name ?? before.name,
      url: url ?? before.url,
      callback: callback ?? moved(before.callback),
      resource,
      scopes: resource ? (scopes ? readScopes(scopes) : before.scopes) : [],
      ...(kind && { kind: readKind(kind) }),
      ...(handle && { handle }),
    };
    if (before.resource && resource !== before.resource) {
      const question = `Agents reach ${before.name} at ${before.resource} now, and have to connect again.`;
      if (!(await sure(`${question} Go on?`))) return;
    }
    await operator.call("update", { id, ...wanted });
    console.log(`${wanted.name} is changed. Its secret is the same.`);
  },
  async permit(named) {
    if (values.to === undefined || values.scopes === undefined)
      throw new Stop(
        'Say who and what: --to "Acme" --scopes read,write. With --scopes none it ends.',
      );
    const operator = await open();
    const project = await find(operator, named);
    const { organizations } = await operator.call("server", {});
    const { to } = values;
    const organization = organizations.find(({ id, name }) => id === to || name === to);
    if (!organization && !/^(group|member):/.test(to))
      throw new Stop(`There is no organization called ${to}.`);
    const principal = (organization ? `organization:${organization.id}` : to) as Principal;
    const scopes = values.scopes === "none" ? [] : readScopes(values.scopes);
    await operator.call("permit", { project: project.id, principal, scopes });
    console.log(
      scopes.length
        ? `${to} may use ${project.name} through Agent Kit: ${scopes.join(", ")}.`
        : `${to} may not use ${project.name} through Agent Kit any more.`,
    );
  },
  async standard(named) {
    if (values.scopes === undefined)
      throw new Stop("Say what agents may do: --scopes read,write. With --scopes none it ends.");
    const { existing = false } = values;
    const operator = await open();
    const project = await find(operator, named);
    const scopes = values.scopes === "none" ? [] : readScopes(values.scopes);
    await operator.call("standard", { project: project.id, scopes, existing });
    console.log(
      scopes.length
        ? `Every new organization${existing ? ", and each there is," : ""} may use ${project.name} through Agent Kit: ${scopes.join(", ")}.`
        : `New organizations do not get ${project.name} any more. Those that have it keep it.`,
    );
  },
  async "new-secret"(named) {
    const operator = await open();
    const { id, name } = await find(operator, named);
    if (!(await sure(`${name} stops working until it has the new secret. Go on?`))) return;
    const { url } = await operator.call("server", {});
    const { secret } = await operator.call("secret", { id });
    console.log(`${name} has a new secret.`);
    hand({ AGENT_ACCESS_URL: url, AGENT_ACCESS_ID: id, AGENT_ACCESS_SECRET: secret });
  },
  async disconnect(named) {
    const operator = await open();
    const { id, name } = await find(operator, named);
    const question = `Nobody can sign in to ${name} any more, and all agents connected to it stop.`;
    if (!(await sure(`${question} Go on?`))) return;
    await operator.call("disconnect", { id });
    console.log(`${name} is disconnected.`);
  },
};

const isCommand = (text: string): text is Command => Object.hasOwn(RUN, text);
const [command, named, ...rest] = positionals;
if (values.help || command === undefined) console.log(HELP);
else if (!isCommand(command) || rest.length) {
  console.error(
    rest.length ? `"${rest[0]}" is too much. Put a name of several words in quotes.\n` : "",
  );
  console.error(HELP);
  process.exitCode = 2;
} else
  try {
    await RUN[command](named);
  } catch (error) {
    if (!(error instanceof Stop || error instanceof AccessError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
