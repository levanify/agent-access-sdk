/**
 * What the host supplies, as small services: each function says in its type which of them it uses. The
 * time of day is `Clock`. `promises.ts` makes them from `Ports` and `Config`.
 */
import { Clock, Context, Effect } from "effect";
import type { DatabaseFailed, GuardFailed, MailFailed } from "./errors.ts";
import type { Config, Mail, Ports, Sql, SqlResult, Statement } from "./ports.ts";

/** Asked through the functions of `db/database.ts`. */
export class Database extends Context.Service<
  Database,
  {
    readonly dialect: Sql["dialect"];
    readonly batch: (
      statements: Statement[],
    ) => Effect.Effect<SqlResult[], DatabaseFailed | GuardFailed>;
  }
>()("agent-access/Database") {}

export class Settings extends Context.Service<Settings, Config>()("agent-access/Settings") {}

/** Without one, links are shown for people to pass on. */
export class Mailer extends Context.Service<
  Mailer,
  {
    /** Whether there is a mail server. */
    readonly here: Effect.Effect<boolean>;
    readonly send: (mail: Mail) => Effect.Effect<void, MailFailed>;
  }
>()("agent-access/Mailer") {}

/** Work that goes on when nobody waits for it. All of it begins right away. */
export class Later extends Context.Service<
  Later,
  {
    /** The host lets it end, also when the answer is out. */
    readonly after: <E, R>(work: Effect.Effect<unknown, E, R>) => Effect.Effect<void, never, R>;
    /** Gives a way to wait for it, which can be left. */
    readonly begin: <A, R>(
      work: Effect.Effect<A, never, R>,
    ) => Effect.Effect<Effect.Effect<A>, never, R>;
  }
>()("agent-access/Later") {}

export class Audit extends Context.Service<
  Audit,
  { readonly told: (entry: Parameters<NonNullable<Ports["audit"]>>[0]) => Effect.Effect<void> }
>()("agent-access/Audit") {}

/** The clock of this computer. better-auth reads it, so its rows are compared with this one. */
export class RealClock extends Context.Service<RealClock, Clock.Clock>()(
  "agent-access/RealClock",
) {}

/** All of them. */
export type Host = Audit | Database | Later | Mailer | RealClock | Settings;

export const currentTime = Effect.map(Clock.currentTimeMillis, (at) => new Date(at));
export const realTime = Effect.flatMap(RealClock, (clock) =>
  Effect.map(clock.currentTimeMillis, (at) => new Date(at)),
);
