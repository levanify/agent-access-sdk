/** What both APIs take. Says the same about a wrong input as before, word for word. */
import {
  type ActionRecord,
  type Api,
  type Operation,
  type OperatorApi,
  type OperatorOperation,
  OUTCOMES,
  PROJECT_KINDS,
  type Principal,
  SCOPES,
} from "@agent-access/client";
import {
  dropping,
  explain,
  int,
  isoDateTime,
  type Problem,
  reading,
  uuid,
} from "@agent-kit/product/effect/schema";
import { Result, Schema } from "effect";

const { String: Str, Finite, NullOr, optional, Literals, isPattern } = Schema;
const list = <S extends Schema.Constraint>(each: S) => Schema.mutable(Schema.Array(each));
const text = (most: number, least = 0) =>
  least
    ? Str.check(Schema.isMinCodePoints(least), Schema.isMaxCodePoints(most))
    : Str.check(Schema.isMaxCodePoints(most));
const from = (least: number, most: number) =>
  int.check(Schema.isGreaterThanOrEqualTo(least), Schema.isLessThanOrEqualTo(most));

/** Without control characters: Postgres cannot store some of them. */
const Id = text(100, 1).check(isPattern(/^\P{Cc}+$/u));
const Text = text(300);
const isPrincipal = (value: string): value is Principal =>
  /^(everyone|(person|group|organization|invite):\w+|member:\w+:\w+)$/.test(value);
const Principals = (most: number) =>
  list(text(300).pipe(Schema.refine(isPrincipal, { message: "Not a principal." }))).check(
    Schema.isMaxLength(most),
  );
const Scopes = list(Literals(SCOPES));

/** Fields that are not here are left out: products are updated apart, and may say more one day. */
export const Action: Schema.Decoder<ActionRecord> = dropping({
  ...{ id: uuid, at: isoDateTime, organization: Id, person: Id, connection: Id },
  // As `traceOf` in the client reads it. It comes from a header, so anybody can send one.
  trace: NullOr(
    Str.check(
      isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, {
        message: "Invalid GUID",
      }),
    ),
  ),
  action: Str.check(isPattern(/^[\w.-]{1,128}$/)),
  outcome: Literals(OUTCOMES),
  item: NullOr(text(200).check(isPattern(/^\P{Cc}*$/u))),
  ms: NullOr(from(0, 86_400_000)),
  product: optional(text(20)),
});
export const Actions = dropping({
  actions: list(Schema.Unknown).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
});

/** Of `record` each action is read by itself. */
export const PROJECT_INPUTS: {
  readonly [Name in Exclude<Operation, "record">]: Schema.Decoder<Api[Name]["input"]>;
} = {
  identity: dropping({ person: Id }),
  agent: dropping({ token: text(500, 1) }),
  search: dropping({ person: Id, organization: Id, text: Text }),
  describe: dropping({ principals: Principals(500) }),
  members: dropping({ offset: optional(from(0, 10_000_000)), principals: Principals(200) }),
  rules: dropping({ organization: Id }),
  invite: dropping({
    person: Id,
    organization: Id,
    email: Text,
    about: Text,
    returnTo: text(2_000),
  }),
  reachable: dropping({ person: Id }),
  products: dropping({ token: text(500, 1), handle: optional(text(20)) }),
  pass: dropping({ person: Id, resource: text(2_000) }),
  reserve: dropping({
    organization: Id,
    person: NullOr(Id),
    reference: text(200, 1),
    what: text(200, 1),
    credits: Finite,
    minutes: from(1, 24 * 60),
  }),
  settle: dropping({ id: Id, credits: Finite }),
};

/** The operator knows what they write. */
const Name = text(100, 1);
const Address = text(2_000);
const Project = {
  name: Text,
  url: Address,
  callback: Address,
  resource: NullOr(Address),
  scopes: Scopes,
  kind: optional(Literals(PROJECT_KINDS)),
  handle: optional(text(20)),
};
const isPermitted = (value: string): value is Principal =>
  /^(organization:\w+|group:\w+|member:\w+:\w+)$/.test(value);

export const OPERATOR_INPUTS: {
  readonly [Name in OperatorOperation]: Schema.Decoder<OperatorApi[Name]["input"]>;
} = {
  server: dropping({}),
  begin: dropping({ name: Text, email: Text }),
  organization: dropping({ name: Text }),
  invite: dropping({ organization: Name, email: Text, role: Literals(["admin", "member"]) }),
  connect: dropping(Project),
  update: dropping({ ...Project, id: Name }),
  secret: dropping({ id: Name }),
  disconnect: dropping({ id: Name }),
  permit: dropping({
    project: Name,
    principal: text(300).pipe(
      Schema.refine(isPermitted, { message: "Name an organization, a group or a member." }),
    ),
    scopes: Scopes,
  }),
  standard: dropping({ project: Name, scopes: Scopes, existing: optional(Schema.Boolean) }),
  actions: dropping({ organization: Name, after: optional(text(200)) }),
};

/** The value, or the first thing that is wrong with it. */
export const read = <A>(
  schema: Schema.Decoder<A>,
  input: unknown,
): Result.Result<A, Problem | undefined> =>
  Result.mapError(Schema.decodeUnknownResult(schema, reading)(input), (error) => explain(error)[0]);
