import { ConfigError } from "@agent-access/core";
import { startServer } from "./server.ts";
import { readSettings, type Settings } from "./settings.ts";

/** Container platforms kill the process 30 seconds after SIGTERM. */
const SHUTDOWN_MS = 25_000;

async function main() {
  // The database and key file are for this user only.
  process.umask(0o077);
  const settings = readSettings(process.env);
  const server = await startServer(settings);
  announce(settings);

  let stopping = false;
  const stop = async () => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log("Stopping: finishing requests in progress");
    setTimeout(() => process.exit(1), SHUTDOWN_MS).unref();
    await server.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

function announce({ config, databaseUrl, showOwnerKey, dataDir }: Settings) {
  const database = databaseUrl ? "Postgres" : `SQLite in ${dataDir}`;
  console.log(`Agent Access is running at ${config.appOrigin}`);
  console.log(`Data: ${database}.`);
  const signIn = `Sign in at ${config.appOrigin}/signin with the owner key`;
  console.log(showOwnerKey ? `\n${signIn}:\n  ${config.ownerKey}\n` : `${signIn}.`);
}

main().catch((error) => {
  console.error(error instanceof ConfigError ? `Cannot start. ${error.message}` : error);
  process.exit(1);
});
