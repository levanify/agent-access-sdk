#!/usr/bin/env node
/** `agent-access`: connects products to Agent Access, and looks after their secrets. */
import { HELP, parse } from "./arguments.ts";
import { COMMANDS, type Command } from "./commands.ts";
import { environment, isAsking, isShown } from "./environment.ts";

const isCommand = (text: string): text is Command => Object.hasOwn(COMMANDS, text);

function read() {
  try {
    return parse(process.argv.slice(2));
  } catch (error) {
    return { wrong: error instanceof Error ? error.message : String(error) };
  }
}
function refuse(why: string) {
  process.stderr.write(`${why && `${why}\n`}\n${HELP}\n`);
  process.exitCode = 2;
}
const typed = read();
if ("wrong" in typed) {
  refuse(typed.wrong);
} else {
  const { values: flags, positionals } = typed;
  const [command, named, ...rest] = positionals;
  if (flags.help || command === undefined) process.stdout.write(`${HELP}\n`);
  else if (!isCommand(command) || rest.length) {
    refuse(rest.length ? `"${rest[0]}" is too much. Put a name of several words in quotes.` : "");
  } else {
    // Loaded now, so that help does not wait for it.
    const { runCommand } = await import("./promises.ts");
    process.exitCode = await runCommand({
      ...{ command, named, flags, isAsking, isShown, env: environment },
    });
  }
}
