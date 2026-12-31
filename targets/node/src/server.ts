import { mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { createAccess, migrate, type Sql } from "@agent-access/core";
import { createHttpServer } from "./http.ts";
import { openMail } from "./mail.ts";
import { createOutbound } from "./outbound.ts";
import type { Settings } from "./settings.ts";
import { openSqlite } from "./sqlite.ts";

/** For the requests that are running when the server stops. Somebody may never send the rest of one. */
const PATIENCE_MS = 5_000;

export interface RunningServer {
  port: number;
  /** Stop accepting, give running requests a moment, finish deferred work, close the database. */
  close(): Promise<void>;
}

export async function startServer(settings: Settings): Promise<RunningServer> {
  mkdirSync(settings.dataDir, { recursive: true });
  const db = await openDatabase(settings);
  await migrate(db);

  const deferred = new Set<Promise<unknown>>();
  const access = createAccess(
    {
      db,
      audit(entry) {
        if (process.env.AGENT_ACCESS_AUDIT === "1")
          console.log(JSON.stringify({ at: new Date().toISOString(), event: "access", ...entry }));
      },
      outbound: createOutbound(),
      mail: settings.mail && openMail(settings.mail),
      now: () => new Date(),
      defer(work) {
        const tracked = work
          .catch((error) => console.error("Background work failed:", error))
          .finally(() => deferred.delete(tracked));
        deferred.add(tracked);
      },
    },
    settings.config,
  );
  const server = createHttpServer(access, {
    scheme: new URL(settings.config.appOrigin).protocol as "http:" | "https:",
    trustProxy: settings.trustProxy,
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(settings.port, resolve);
  });

  return {
    port: (server.address() as AddressInfo).port,
    async close() {
      // Otherwise a connection that has just been answered stays open for minutes, and so do we.
      server.keepAliveTimeout = 1;
      const late = setTimeout(() => server.closeAllConnections(), PATIENCE_MS);
      await new Promise((resolve) => server.close(resolve));
      clearTimeout(late);
      await Promise.all(deferred);
      await db.close();
    },
  };
}

type Database = Sql & { close(): void | Promise<void> };

// Loaded when used: many servers do not need a Postgres client.
async function openDatabase({ databaseUrl, databasePool, dataDir }: Settings): Promise<Database> {
  if (!databaseUrl) return openSqlite(join(dataDir, "agent-access.db"));
  return (await import("./postgres.ts")).openPostgres(databaseUrl, databasePool);
}
