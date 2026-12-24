/** The project's own data. Sharing is one more table of it, with the principals as plain text. */
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Principal, Role, Share } from "@agent-access/client";

export interface Note {
  id: string;
  organization: string;
  title: string;
  body: string;
}

export function openStore(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY, organization TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS shares (
      note TEXT NOT NULL REFERENCES notes (id), principal TEXT NOT NULL, role TEXT NOT NULL,
      PRIMARY KEY (note, principal)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS shares_by_principal ON shares (principal);
  `);
  const rows = <Row>(text: string, ...params: string[]) =>
    db.prepare(text).all(...params) as unknown as Row[];
  const share = (note: string, { principal, role }: Share) =>
    db
      .prepare(
        `INSERT INTO shares (note, principal, role) VALUES (?, ?, ?)
         ON CONFLICT (note, principal) DO UPDATE SET role = excluded.role`,
      )
      .run(note, principal, role);

  return {
    /** What was shared with any of these. Public notes are not listed: they are opened by address. */
    listFor: (principals: readonly Principal[]) =>
      rows<Note>(
        `SELECT DISTINCT n.* FROM notes n JOIN shares s ON s.note = n.id
         WHERE s.principal IN (${principals.map(() => "?").join(", ")}) ORDER BY n.title`,
        ...principals,
      ),
    find: (id: string) => rows<Note>("SELECT * FROM notes WHERE id = ?", id)[0] ?? null,
    create(note: Omit<Note, "id">, owner: Principal): Note {
      const id = randomUUID();
      db.exec("BEGIN");
      db.prepare("INSERT INTO notes (id, organization, title, body) VALUES (?, ?, ?, ?)").run(
        ...[id, note.organization, note.title, note.body],
      );
      share(id, { principal: owner, role: "owner" });
      db.exec("COMMIT");
      return { id, ...note };
    },
    write: (id: string, body: string) =>
      db.prepare("UPDATE notes SET body = ? WHERE id = ?").run(body, id),
    shares: (id: string) =>
      rows<{ principal: Principal; role: Role }>(
        "SELECT principal, role FROM shares WHERE note = ? ORDER BY rowid",
        id,
      ),
    share,
    unshare: (id: string, principal: Principal) =>
      db.prepare("DELETE FROM shares WHERE note = ? AND principal = ?").run(id, principal),
    close: () => db.close(),
  };
}
export type Store = ReturnType<typeof openStore>;
