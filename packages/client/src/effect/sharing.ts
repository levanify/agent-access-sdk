/**
 * The server side of `<agent-share>`. The project says who asks and for which item, and stores the
 * result. This checks everything in between.
 */
import { Effect, Option, Result, Schema } from "effect";
import {
  type Identity,
  type Invited,
  type Listed,
  type Principal,
  ROLES,
  type Role,
} from "../api.ts";
import { roleFrom } from "../roles.ts";
import type { Added, Share, Sharing } from "../types.ts";
import { type AccessFailure, AccessRefused, AccessUnreachable, refused } from "./errors.ts";
import type { Directory } from "./people.ts";

/**
 * Whether the change may still be made to these shares. Refuses when it may not: it would take away the
 * last owner, or whoever makes it lost their own role meanwhile.
 */
export type Check = (shares: readonly Share[]) => Result.Result<void, AccessRefused>;

export interface SharedItem<E = never, R = never> {
  readonly name: string;
  /** Full address, for whoever is invited to it. */
  readonly url: string;
  /** The organization it belongs to. Something of one person alone cannot be shared. */
  readonly organization: string;
  /** What this person may give and take away, weakest first. Empty when they may only look. */
  readonly roles: readonly Role[];
  /** Shown before somebody new gets in, such as "They can read all 3,587 documents in it." */
  readonly warning?: string | undefined;
  /**
   * False for something that is never open to people who are not signed in. New shares are refused,
   * and those from before are the project's to remove.
   */
  readonly publicly?: boolean | undefined;
  readonly list: Effect.Effect<readonly Share[], E, R>;
  /**
   * Adds the principal, or changes its role. In the transaction of the change, read the shares and
   * `yield* Effect.fromResult(check(shares))`. Without it, two owners who remove each other at once leave
   * nobody, and somebody who is removed at that moment can still share.
   */
  readonly put: (share: Share, check: Check) => Effect.Effect<void, E | AccessFailure, R>;
  readonly remove: (
    principal: Principal,
    check: Check,
  ) => Effect.Effect<void, E | AccessFailure, R>;
}

/** Answers one request about who can open an item. `by` has to be allowed to open it already. */
export const answerSharing = Effect.fn("People.answerSharing")(function* <E, R>(
  directory: Directory,
  request: Request,
  by: Identity,
  item: SharedItem<E, R>,
) {
  return yield* run(directory, request, by, item).pipe(
    Effect.map((answer) => Response.json(answer, { headers: { "cache-control": "no-store" } })),
    Effect.catchIf(isOurs, ({ code, message, status }) =>
      Effect.succeed(Response.json({ error: { code, message } }, { status })),
    ),
  );
});
/** What the project itself fails with is not ours to answer. */
const isOurs = Schema.is(Schema.Union([AccessRefused, AccessUnreachable]));

const run = Effect.fnUntraced(function* <E, R>(
  directory: Directory,
  request: Request,
  by: Identity,
  item: SharedItem<E, R>,
): Effect.fn.Return<Sharing | Listed[] | Added | { removed: true }, E | AccessFailure, R> {
  if ("agent" in by)
    return yield* refused("forbidden", "Agents cannot see or change who has access. Ask a person.");
  const { organization } = item;
  if (request.method === "GET") {
    const text = new URL(request.url).searchParams.get("search");
    if (text !== null)
      return item.roles.length === 0
        ? []
        : yield* directory.call("search", { person: by.person.id, organization, text });
    return yield* overview(directory, by, item);
  }

  if (item.roles.length === 0)
    return yield* refused("forbidden", "You cannot change who has access. Ask an owner.");
  if (!belongs(by, item))
    return yield* refused("forbidden", "Only members of its organization can share this.");
  // `item.roles` is from now. What follows takes a while, and the request decides how long.
  const rankOf = (shares: readonly Share[]) => {
    const own = roleFrom(shares, by, { sharePublicly: false });
    return own ? ROLES.indexOf(own) : -1;
  };
  const rank = rankOf(yield* item.list);
  const input = yield* readChange(request, item);
  const { role } = input;
  if (request.method === "POST" && !(role && item.roles.includes(role)))
    return yield* refused("invalid", `Choose one of: ${item.roles.join(", ")}.`);
  // Before the invitation, which may be emailed.
  if (role === "owner" && "email" in input)
    return yield* refused("invalid", "Pick the new owner from the list, not by their address.");
  // An address can be that of somebody who is on the list already, so first find out who it is.
  const { listed, url, emailed }: Omit<Invited, "listed"> & { listed: Listed | null } =
    request.method === "DELETE"
      ? { listed: null, url: null }
      : yield* whom(directory, by, item, input);
  const principal = listed?.principal ?? ("principal" in input ? input.principal : null);
  const before = yield* item.list;
  const now = before.find((share) => share.principal === principal);
  const gone = now?.role === "owner" && role !== "owner" ? yield* whoLeft(directory, before) : [];
  const check: Check = (shares) => {
    if (rankOf(shares) < rank)
      return Result.fail(
        refused("forbidden", "Your own access has just changed. Open the page again."),
      );
    const current = shares.find((share) => share.principal === principal);
    // Somebody who may not give a role may not take it away either.
    if (current && !item.roles.includes(current.role))
      return Result.fail(refused("forbidden", "You cannot change their access. Ask an owner."));
    const isOther = (share: Share) =>
      share.role === "owner" && share.principal !== principal && !gone.includes(share.principal);
    if (current?.role === "owner" && role !== "owner" && !shares.some(isOther))
      return Result.fail(
        refused("conflict", "Somebody has to own it. Make another person owner first."),
      );
    return Result.void;
  };
  yield* Effect.fromResult(check(before));

  if (!listed || !role) {
    if (now) yield* item.remove(now.principal, check);
    return { removed: true };
  }
  if (listed.principal === "everyone" && role !== item.roles[0])
    return yield* refused("invalid", `Everyone on the internet can only be ${item.roles[0]}.`);
  if (role === "owner" && listed.kind !== "person")
    return yield* refused("invalid", "Only one person at a time can be made owner.");
  yield* item.put({ principal: listed.principal, role }, check);
  return { share: { ...listed, role }, url, emailed };
});

/** The owners who are not in the organization any more, and so cannot open it. */
const whoLeft = Effect.fnUntraced(function* (directory: Directory, shares: readonly Share[]) {
  const principals = shares
    .filter(({ principal, role }) => role === "owner" && principal.startsWith("member:"))
    .map(({ principal }) => principal);
  const listed = yield* directory.call("describe", { principals });
  return listed.filter((each) => each.organization === null).map(({ principal }) => principal);
});

const belongs = (by: Identity, { organization }: Pick<SharedItem, "organization">) =>
  by.organizations.some(({ id }) => id === organization);

const overview = Effect.fnUntraced(function* <E, R>(
  directory: Directory,
  by: Identity,
  item: SharedItem<E, R>,
): Effect.fn.Return<Sharing, E | AccessFailure, R> {
  // Whoever is from elsewhere can open the item, and does not learn who else can.
  const inside = belongs(by, item);
  const shares = inside ? yield* item.list : [];
  const [listed, rules] = yield* Effect.all(
    [
      directory.call("describe", { principals: shares.map((share) => share.principal) }),
      directory.rules(item.organization),
    ],
    { concurrency: 2 },
  );
  const roles = new Map(shares.map((share) => [share.principal, share.role]));
  const mine = by.organizations.find(({ id }) => id === item.organization);
  return {
    name: item.name,
    roles: inside ? item.roles : [],
    organization: mine ? { id: mine.id, name: mine.name } : null,
    rules: { ...rules, sharePublicly: rules.sharePublicly && item.publicly !== false },
    warning: item.warning,
    shares: listed.map((each) => ({ ...each, role: roles.get(each.principal) as Role })),
  };
});

type Change = { role?: Role | undefined } & ({ principal: Principal } | { email: string });

const readChange = Effect.fnUntraced(function* (
  request: Request,
  item: Pick<SharedItem, "url">,
): Effect.fn.Return<Change, AccessRefused> {
  // A form on another site can send neither this type nor our origin.
  const json = /^application\/json\b/i.test(request.headers.get("content-type") ?? "");
  const origin = request.headers.get("origin");
  if (!json || (origin !== null && origin !== new URL(item.url).origin))
    return yield* refused("forbidden", "Open the page again and share from there.");
  if (request.method !== "POST" && request.method !== "DELETE")
    return yield* refused("invalid", "Use GET, POST or DELETE.");
  const body = Option.getOrNull(
    changeIn(yield* Effect.promise((): Promise<unknown> => request.json().catch(() => null))),
  );
  const role = ROLES.find((each) => each === body?.role);
  if (typeof body?.principal === "string") return { principal: body.principal as Principal, role };
  if (typeof body?.email === "string" && request.method === "POST")
    return { email: body.email, role };
  return yield* refused("invalid", "Say whom to share with.");
});
const changeIn = Schema.decodeUnknownOption(
  Schema.Struct({
    ...{ role: Schema.optional(Schema.Unknown), principal: Schema.optional(Schema.Unknown) },
    email: Schema.optional(Schema.Unknown),
  }),
);

/** Only who belongs to the item's organization, or was invited by it from outside. */
const whom = Effect.fnUntraced(function* <E, R>(
  directory: Directory,
  by: Identity,
  item: SharedItem<E, R>,
  input: Change,
): Effect.fn.Return<Invited, AccessFailure> {
  const { organization } = item;
  if ("email" in input)
    return yield* directory.call("invite", {
      ...{ person: by.person.id, organization, email: input.email },
      ...{ about: item.name, returnTo: item.url },
    });
  const { principal } = input;
  if (principal === "everyone" && item.publicly === false)
    return yield* refused("forbidden", "This can only be shared with people who sign in.");
  const [listed] = yield* directory.call("describe", { principals: [principal] });
  if (!listed) return yield* refused("not_found", "They are no longer here. Search again.");
  const rules = yield* directory.rules(organization);
  if (principal === "everyone" ? !rules.sharePublicly : listed.organization !== organization)
    return yield* refused(
      "forbidden",
      principal === "everyone"
        ? "Your organization does not allow opening things to the internet. Ask an admin."
        : "They do not belong to the organization of this item. Type their email address instead.",
    );
  if (listed.kind === "invite" && !rules.shareOutside)
    return yield* refused(
      "forbidden",
      "Your organization does not allow sharing with people outside it. Ask an admin.",
    );
  return { listed, url: null };
});
