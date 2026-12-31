/** What `agent-access` can do: what each command takes, and what it is for. */
export const COMMANDS = {
  connect: ["[product]", "connect a product of Agent Kit, or an app of your own"],
  list: ["", "what is connected"],
  update: ["<project>", "change its name, addresses, handle, or what agents may do"],
  permit: ["<project>", "let an organization use it through Agent Kit: --to and --scopes"],
  standard: ["<project>", "let every new organization use it: --scopes, and --existing for all"],
  "new-secret": ["<project>", "when its secret was lost or seen. The old one stops at once"],
  disconnect: ["<project>", "nobody can sign in to it any more. Its own data stays"],
} as const satisfies Record<string, [string, string]>;
export type Command = keyof typeof COMMANDS;

export const usage = () =>
  Object.entries(COMMANDS)
    .map(([name, [takes, says]]) => `  ${`agent-access ${name} ${takes}`.padEnd(35)}${says}`)
    .join("\n");
