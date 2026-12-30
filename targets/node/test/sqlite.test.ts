import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conformance } from "@agent-access/core/testing";
import { openSqlite } from "../src/sqlite.ts";

conformance("SQLite", async () => {
  const folder = await mkdtemp(join(tmpdir(), "agent-access-"));
  const open = (name: string) => openSqlite(join(folder, name));
  const [db, first, second] = [open("data.db"), open("new.db"), open("new.db")];
  const old = open("old.db");
  return {
    db,
    empty: [first, second],
    old,
    async close() {
      for (const each of [db, old, first, second]) each.close();
      await rm(folder, { recursive: true });
    },
  };
});
