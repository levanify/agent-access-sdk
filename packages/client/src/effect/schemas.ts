/**
 * What Agent Access answers, checked where it comes in. The types are in `api.ts`, and the compiler
 * refuses a schema that says something else.
 *
 * The two are upgraded apart. So a word that this client does not know yet, such as a new role, is no
 * mistake, and fields that it does not know stay where they are.
 */
import { Schema } from "effect";
import {
  type AgentIdentity as AgentIdentityType,
  type Api,
  type Identity as IdentityType,
  type Invited as InvitedType,
  type KitProduct as KitProductType,
  type Listed as ListedType,
  type Membership as MembershipType,
  type Members as MembersType,
  type Operation,
  type Pass as PassType,
  type Person as PersonType,
  type Principal as PrincipalType,
  type Reachable as ReachableType,
  type Reservation as ReservationType,
  ROLES,
  type Rules as RulesType,
  SCOPES,
  type Scope as ScopeType,
} from "../api.ts";

/** For what a product takes in or stores. */
export const Role = Schema.Literals(ROLES);
export const Scope = Schema.Literals(SCOPES);
/** `person:…`, `member:…`, `group:…`, `organization:…`, `invite:…` or `everyone`. */
export const Principal = Schema.declare(
  (value): value is PrincipalType =>
    typeof value === "string" &&
    (value === "everyone" || /^(person|member|group|organization|invite):./.test(value)),
  { identifier: "Principal" },
);

/** One of a list of words that newer servers may add to. */
const word = <Word extends string>() =>
  Schema.declare((value): value is Word => typeof value === "string", { identifier: "Word" });
const some = <S extends Schema.Constraint>(each: S) => Schema.mutable(Schema.Array(each));
const TextOrNull = Schema.NullOr(Schema.String);
const Scopes = some(word<ScopeType>());
const Nothing = Schema.declare(
  (value): value is Record<string, never> => typeof value === "object" && value !== null,
  { identifier: "Nothing" },
);

export const Rules: Schema.Schema<RulesType> = Schema.Struct({
  shareOutside: Schema.Boolean,
  sharePublicly: Schema.Boolean,
});
export const Person: Schema.Schema<PersonType> = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  email: Schema.String,
  confirmed: Schema.Boolean,
});
const Membership: Schema.Schema<MembershipType> = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  role: word<MembershipType["role"]>(),
  rules: Rules,
});
const identity = {
  person: Person,
  organizations: some(Membership),
  principals: some(word<PrincipalType>()),
  signedOutAt: TextOrNull,
};
export const Identity: Schema.Schema<IdentityType> = Schema.Struct(identity);
export const AgentIdentity: Schema.Schema<AgentIdentityType> = Schema.Struct({
  ...identity,
  kit: Schema.optionalKey(Schema.Struct({ personal: Schema.Boolean })),
  agent: Schema.Struct({ id: Schema.String, name: Schema.String }),
  scopes: Scopes,
  organization: TextOrNull,
});
export const Listed: Schema.Schema<ListedType> = Schema.Struct({
  principal: word<PrincipalType>(),
  kind: word<ListedType["kind"]>(),
  name: Schema.String,
  detail: Schema.String,
  waiting: Schema.Boolean,
  organization: TextOrNull,
});
const Invited: Schema.Schema<InvitedType> = Schema.Struct({
  listed: Listed,
  url: TextOrNull,
  emailed: Schema.optionalKey(Schema.Boolean),
});
const Reservation: Schema.Schema<ReservationType> = Schema.Struct({
  id: Schema.String,
  available: Schema.NullOr(Schema.Finite),
});
const Members: Schema.Schema<MembersType> = Schema.Struct({
  principal: word<PrincipalType>(),
  people: some(Person),
  more: Schema.Boolean,
});
const Reachable: Schema.Schema<ReachableType> = Schema.Struct({
  name: Schema.String,
  resource: Schema.String,
  scopes: Scopes,
  allowed: Schema.NullOr(Schema.Struct({ organization: TextOrNull, scopes: Scopes })),
});
const Pass: Schema.Schema<PassType> = Schema.Struct({
  token: Schema.String,
  expiresAt: Schema.String,
});
const KitProduct: Schema.Schema<KitProductType> = Schema.Struct({
  handle: Schema.String,
  name: Schema.String,
  resource: Schema.String,
  personal: Schema.Boolean,
  scopes: Scopes,
  pass: Pass,
});

type Answers = { readonly [Name in Operation]: (answer: unknown) => answer is Api[Name]["output"] };
/** Says whether this is an answer to that operation, and leaves it as it came. */
export const answers: Answers = {
  products: Schema.is(some(KitProduct)),
  record: Schema.is(Nothing),
  identity: Schema.is(Identity),
  agent: Schema.is(AgentIdentity),
  search: Schema.is(some(Listed)),
  describe: Schema.is(some(Listed)),
  members: Schema.is(some(Members)),
  rules: Schema.is(Rules),
  invite: Schema.is(Invited),
  reachable: Schema.is(some(Reachable)),
  pass: Schema.is(Pass),
  reserve: Schema.is(Reservation),
  settle: Schema.is(Schema.Struct({ available: Schema.NullOr(Schema.Finite) })),
};

/** What the API answers when something fails. */
export const isFailure = Schema.is(
  Schema.Struct({
    error: Schema.Struct({ code: Schema.String, message: Schema.optionalKey(Schema.String) }),
  }),
);
