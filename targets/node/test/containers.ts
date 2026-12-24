/** Starts Postgres, runs the tests against it, and removes it. */
import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";

const NAME = "agent-access-test-pg";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();

docker(
  ...["run", "--detach", "--rm", "--memory", "1g", "--name", NAME, "--publish", "127.0.0.1::5432"],
  // Not byte order, so an order that depends on the database's locale shows up.
  ...["--env", "POSTGRES_INITDB_ARGS=--locale-provider=icu --icu-locale=en-US"],
  ...["--env", "POSTGRES_PASSWORD=test", "postgres:17-alpine"],
);
let status = 1;
try {
  const address = docker("port", NAME, "5432").split("\n")[0] as string;
  const url = `postgres://postgres:test@${address}/postgres`;
  for (let tries = 0; ; tries++)
    try {
      const client = new pg.Client(url);
      await client.connect();
      await client.end();
      break;
    } catch (error) {
      if (tries === 240) throw error;
      await sleep(500);
    }
  const tests = process.argv.slice(2);
  status =
    spawnSync("pnpm", ["exec", "vitest", "run", ...(tests.length ? tests : ["targets/node"])], {
      cwd: new URL("../../..", import.meta.url),
      env: { ...process.env, TEST_DATABASE_URL: url },
      stdio: "inherit",
    }).status ?? 1;
} finally {
  docker("rm", "--force", NAME);
}
process.exit(status);
