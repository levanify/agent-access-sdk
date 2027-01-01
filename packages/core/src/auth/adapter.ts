import { type CleanedWhere, createAdapterFactory } from "better-auth/adapters";
import { APIError } from "better-auth/api";
import { Effect } from "effect";
import { all, batch, first } from "../db/database.ts";
import { isAllowed } from "../directory/connections.ts";
import { SignInFailed } from "../errors.ts";
import type { SqlValue, Statement } from "../ports.ts";
import { storedTexts } from "../stored.ts";
import type { Run } from "./better.ts";

const snake = (name: string) => name.replace(/[A-Z]+/g, (letters) => `_${letters.toLowerCase()}`);
const table = (model: string) => `auth_${snake(model)}`;

const COMPARE: Partial<Record<NonNullable<CleanedWhere["operator"]>, string>> = {
  eq: "=",
  ne: "<>",
  lt: "<",
  lte: "<=",
  gt: ">",
  gte: ">=",
};

/** Null for a comparison that we do not have. */
function condition({ field, operator, value }: CleanedWhere): Statement | null {
  const column = snake(field);
  if (Array.isArray(value)) {
    if (value.length === 0) return { sql: operator === "in" ? "1 = 0" : "1 = 1" };
    const list = value.map(() => "?").join(", ");
    return { sql: `${column} ${operator === "in" ? "IN" : "NOT IN"} (${list})`, params: value };
  }
  if (value === null) return { sql: `${column} IS ${operator === "ne" ? "NOT NULL" : "NULL"}` };
  const compare = COMPARE[operator ?? "eq"];
  if (!compare) return null;
  return { sql: `${column} ${compare} ?`, params: [value as SqlValue] };
}

/** better-auth's rule: every AND condition holds, and at least one of the OR conditions if any. */
const where = Effect.fnUntraced(function* (conditions: CleanedWhere[] = []) {
  const and: Statement[] = [];
  const or: Statement[] = [];
  for (const each of conditions) {
    const made = condition(each);
    // The features we use never search by substring. Better to hear about it than to guess.
    if (!made)
      return yield* Effect.die(
        new Error(`The auth database adapter does not support "${each.operator}"`),
      );
    (each.connector === "OR" ? or : and).push(made);
  }
  const parts = and.map((c) => c.sql);
  if (or.length) parts.push(`(${or.map((c) => c.sql).join(" OR ")})`);
  return {
    sql: parts.length ? ` WHERE ${parts.join(" AND ")}` : "",
    params: [...and, ...or].flatMap((c) => c.params ?? []),
  };
});

/**
 * better-auth stores a refresh token some time after it looked at the code or the token before it. If
 * the connection ended in between, one that is stored now would go on renewing itself, and work again
 * once the person allows the same client.
 */
const storeAllowed = Effect.fnUntraced(function* (
  { sql: into, params = [] }: Statement,
  token: Record<string, unknown>,
) {
  const [resource = ""] = token.resources ? storedTexts(String(token.resources)) : [];
  const allowed = isAllowed(String(token.userId), String(token.clientId), resource);
  const [stored] = yield* batch([
    {
      sql: `${into} SELECT ${params.map(() => "?").join(", ")} WHERE ${allowed.sql}`,
      params: [...params, ...(allowed.params ?? [])],
    },
  ]);
  if (!stored?.changes)
    return yield* new SignInFailed({
      cause: new APIError("BAD_REQUEST", { error: "invalid_grant" }),
    });
});

/** Lets better-auth store its data through our database, on any that a host supplies. */
export const sqlAdapter = (run: Run) =>
  createAdapterFactory({
    config: {
      adapterId: "agent-access",
      supportsJSON: false,
      supportsDates: false,
      supportsBooleans: false,
      supportsArrays: false,
      supportsNumericIds: false,
      transaction: false,
    },
    adapter: ({ schema, getDefaultModelName }) => {
      const columns = (model: string) =>
        [...new Set(["id", ...Object.keys(schema[getDefaultModelName(model)]?.fields ?? {})])]
          .map((field) => `${snake(field)} AS "${field}"`)
          .join(", ");
      const one = (model: string, conditions: CleanedWhere[]) =>
        Effect.map(where(conditions), ({ sql, params }) => ({
          sql: ` WHERE id IN (SELECT id FROM ${table(model)}${sql} LIMIT 1)`,
          params,
        }));
      const assign = (values: Record<string, unknown>): Required<Omit<Statement, "mustWin">> => ({
        sql: Object.keys(values)
          .map((field) => `${snake(field)} = ?`)
          .join(", "),
        params: Object.values(values) as SqlValue[],
      });
      const changed = (statement: Statement) =>
        Effect.map(batch([statement]), ([result]) => result?.changes ?? 0);
      const insert = (model: string, data: Record<string, unknown>) => {
        const fields = Object.keys(data);
        const into = `INSERT INTO ${table(model)} (${fields.map(snake).join(", ")})`;
        const params = Object.values(data) as SqlValue[];
        return getDefaultModelName(model) === "oauthRefreshToken"
          ? storeAllowed({ sql: into, params }, data)
          : batch([{ sql: `${into} VALUES (${fields.map(() => "?").join(", ")})`, params }]);
      };

      return {
        create: ({ model, data }) => run(Effect.as(insert(model, data), data)),
        findOne: <T>({ model, where: conditions }: { model: string; where: CleanedWhere[] }) =>
          run(
            Effect.flatMap(where(conditions), ({ sql, params }) =>
              first<T>({
                sql: `SELECT ${columns(model)} FROM ${table(model)}${sql} LIMIT 1`,
                params,
              }),
            ),
          ),
        findMany: <T>({
          model,
          where: conditions,
          limit,
          offset,
          sortBy,
        }: {
          model: string;
          where?: CleanedWhere[] | undefined;
          limit: number;
          offset?: number | undefined;
          sortBy?: { field: string; direction: "asc" | "desc" } | undefined;
        }) => {
          const order = sortBy ? ` ORDER BY ${snake(sortBy.field)} ${sortBy.direction}` : "";
          return run(
            Effect.flatMap(where(conditions), ({ sql, params }) =>
              all<T>({
                sql: `SELECT ${columns(model)} FROM ${table(model)}${sql}${order} LIMIT ? OFFSET ?`,
                params: [...params, limit, offset ?? 0],
              }),
            ),
          );
        },
        count: ({ model, where: conditions }) =>
          run(
            Effect.gen(function* () {
              const { sql, params } = yield* where(conditions);
              const row = yield* first<{ n: number }>({
                sql: `SELECT COUNT(*) AS n FROM ${table(model)}${sql}`,
                params,
              });
              return row?.n ?? 0;
            }),
          ),
        update: <T>({
          model,
          where: conditions,
          update,
        }: {
          model: string;
          where: CleanedWhere[];
          update: T;
        }) => {
          const set = assign(update as Record<string, unknown>);
          return run(
            Effect.flatMap(one(model, conditions), ({ sql, params }) =>
              first<T>({
                sql: `UPDATE ${table(model)} SET ${set.sql}${sql} RETURNING ${columns(model)}`,
                params: [...set.params, ...params],
              }),
            ),
          );
        },
        updateMany: ({ model, where: conditions, update }) => {
          const set = assign(update);
          return run(
            Effect.flatMap(where(conditions), ({ sql, params }) =>
              changed({
                sql: `UPDATE ${table(model)} SET ${set.sql}${sql}`,
                params: [...set.params, ...params],
              }),
            ),
          );
        },
        delete: ({ model, where: conditions }) =>
          run(
            Effect.flatMap(where(conditions), ({ sql, params }) =>
              Effect.asVoid(batch([{ sql: `DELETE FROM ${table(model)}${sql}`, params }])),
            ),
          ),
        deleteMany: ({ model, where: conditions }) =>
          run(
            Effect.flatMap(where(conditions), ({ sql, params }) =>
              changed({ sql: `DELETE FROM ${table(model)}${sql}`, params }),
            ),
          ),
        // The next two decide who wins a race for a code or a refresh token, so each is one statement.
        consumeOne: <T>({ model, where: conditions }: { model: string; where: CleanedWhere[] }) =>
          run(
            Effect.flatMap(one(model, conditions), ({ sql, params }) =>
              first<T>({
                sql: `DELETE FROM ${table(model)}${sql} RETURNING ${columns(model)}`,
                params,
              }),
            ),
          ),
        incrementOne: <T>({
          model,
          where: conditions,
          increment,
          set = {},
        }: {
          model: string;
          where: CleanedWhere[];
          increment: Record<string, number>;
          set?: Record<string, unknown> | undefined;
        }) => {
          const absolute = assign(set);
          const deltas = Object.keys(increment).map(
            (field) => `${snake(field)} = COALESCE(${snake(field)}, 0) + ?`,
          );
          return run(
            Effect.flatMap(one(model, conditions), ({ sql, params }) =>
              first<T>({
                sql: `UPDATE ${table(model)} SET ${[absolute.sql, ...deltas].filter(Boolean).join(", ")}${sql} RETURNING ${columns(model)}`,
                params: [...absolute.params, ...Object.values(increment), ...params],
              }),
            ),
          );
        },
      };
    },
  });
