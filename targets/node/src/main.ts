/** Starts the server, and stops it when it is told to. */
import { SettingsWrong } from "@agent-access/core/effect";
import { Cause, Console, Effect, Exit, Scope } from "effect";
import { environment } from "./environment.ts";
import { SystemFailed } from "./errors.ts";
import { type Settings, settingsOf } from "./parts/settings.ts";
import { running } from "./promises.ts";

/** Container platforms kill the process 30 seconds after SIGTERM. */
const SHUTDOWN = "25 seconds";

const announce = Effect.fnUntraced(function* (settings: Settings) {
  const { config, databaseUrl, showOwnerKey, dataDir } = settings;
  const database = databaseUrl ? "Postgres" : `SQLite in ${dataDir}`;
  yield* Console.log(`Agent Access is running at ${config.appOrigin}`);
  yield* Console.log(`Data: ${database}.`);
  const signIn = `Sign in at ${config.appOrigin}/signin with the owner key`;
  yield* Console.log(showOwnerKey ? `\n${signIn}:\n  ${config.ownerKey}\n` : `${signIn}.`);
});

const SIGNALS = ["SIGTERM", "SIGINT"] as const;
const toldToStop = Effect.callback<void>((resume) => {
  for (const signal of SIGNALS) process.once(signal, () => resume(Effect.void));
});
/** Nobody waits longer than this, and nobody who asks twice waits at all. */
const giveUp = Effect.gen(function* () {
  for (const signal of SIGNALS) process.on(signal, () => process.exit(1));
  yield* Effect.sleep(SHUTDOWN);
  process.exit(1);
});

const program = Effect.gen(function* () {
  // The database and key file are for this user only.
  process.umask(0o077);
  const settings = yield* settingsOf(environment);
  const scope = yield* Scope.make();
  yield* Scope.provide(running(settings), scope);
  yield* announce(settings);
  yield* toldToStop;
  yield* Console.log("Stopping: finishing requests in progress");
  yield* Effect.forkChild(giveUp, { startImmediately: true });
  yield* Scope.close(scope, Exit.void);
  return 0;
}).pipe(
  Effect.catchCause((cause) => {
    const why = Cause.squash(cause);
    const said =
      why instanceof SettingsWrong
        ? `Cannot start. ${why.message}`
        : why instanceof SystemFailed
          ? why.cause
          : why;
    return Effect.as(Console.error(said), 1);
  }),
);

Effect.runCallback(program, {
  onExit: (exit) => process.exit(Exit.isSuccess(exit) ? exit.value : 1),
});
