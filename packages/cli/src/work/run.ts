/** Runs one command, and says in words what went wrong. */
import { Console, Effect } from "effect";
import type { Task } from "../arguments.ts";
import type { Command } from "../commands.ts";
import { goodbye } from "../parts/questions.ts";
import { connect } from "./connect.ts";
import { permit, standard } from "./permits.ts";
import { disconnect, list, newSecret, update } from "./projects.ts";

const RUN = {
  ...{ connect, list, update, permit, standard, "new-secret": newSecret, disconnect },
} satisfies Record<Command, unknown>;

const say = ({ message }: { readonly message: string }) => Effect.as(Console.error(message), 1);
/** Gives the exit code. */
export const run = (task: Task) =>
  RUN[task.command](task).pipe(
    Effect.as(0),
    Effect.catchTags({
      ...{ Told: say, AccessRefused: say, AccessUnreachable: say },
      Left: () => Effect.as(goodbye, 130),
    }),
  );
