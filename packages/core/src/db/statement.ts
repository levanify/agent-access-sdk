/** How SQL is written here. */
import type { SqlValue, Statement } from "../ports.ts";

/** Tagged template for a Statement: sql`SELECT * FROM sites WHERE id = ${id}` */
export function sql(strings: TemplateStringsArray, ...params: SqlValue[]): Statement {
  return { sql: strings.join("?"), params };
}

/** For one statement of a batch that ends what somebody may do. */
export const mustWin = (statement: Statement): Statement => ({ ...statement, mustWin: true });

/**
 * Fails the whole batch unless `condition` (a SQL boolean expression) holds. The `guards` table has
 * CHECK (ok = 1) and stays empty: a failed guard tries to insert a 0, a passing one inserts nothing.
 */
export function guard(condition: Statement): Statement {
  return {
    sql: `INSERT INTO guards (ok) SELECT 0 WHERE NOT (${condition.sql})`,
    params: condition.params ?? [],
  };
}

/** For lists too long for the parameters of one statement, or for one batch. */
export function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
}
