/** What can be typed after `agent-access`. Without Effect, so that help is there at once. */
import { parseArgs } from "node:util";
import { PROJECT_KINDS, SCOPES } from "@agent-access/client";
import { type Command, usage } from "./commands.ts";
import { PRODUCTS } from "./products.ts";

export const HELP = `Connects products to Agent Access.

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

const text = { type: "string" } as const;
/** Throws an error that says which argument is not known. */
export const parse = (args: string[]) =>
  parseArgs({
    args,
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
export type Flags = ReturnType<typeof parse>["values"];

/** One command, as somebody typed it. */
export interface Task {
  readonly command: Command;
  readonly named: string | undefined;
  readonly flags: Flags;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Somebody is there to answer questions. */
  readonly isAsking: boolean;
  /** A person sees what is printed. */
  readonly isShown: boolean;
}
