import type { Sql, SqlResult, Statement } from "../ports.ts";

export { GuardFailed } from "../errors.ts";
export { chunks, guard, sql } from "./statement.ts";

export async function all<Row>(db: Sql, statement: Statement): Promise<Row[]> {
  const [result] = (await db.batch([statement])) as SqlResult<Row>[];
  return (result as SqlResult<Row>).rows;
}

export async function first<Row>(db: Sql, statement: Statement): Promise<Row | null> {
  return (await all<Row>(db, statement))[0] ?? null;
}
