/**
 * The server side of `<agent-share>`. The project says who asks and for which item, and stores the
 * result. This checks everything in between.
 */
import { type Directory, roleFrom, type Share } from "./access.ts";
import {
  AccessError,
  type Identity,
  type Invited,
  type Listed,
  type Principal,
  ROLES,
  type Role,
  type Rules,
} from "./contracts.ts";

/**
 * Whether the change may still be made to these shares. Throws an `AccessError` when it may not: it would
 * take away the last owner, or whoever makes it lost their own role meanwhile.
 */
export type Check = (shares: readonly Share[]) => void;

export interface SharedItem {
  name: string;
  /** Full address, for whoever is invited to it. */
  url: string;
  /** The organization it belongs to. Something of one person alone cannot be shared. */
  organization: string;
  /** What this person may give and take away, weakest first. Empty when they may only look. */
  roles: readonly Role[];
  /** Shown before somebody new gets in, such as "They can read all 3,587 documents in it." */
  warning?: string | undefined;
  /**
   * False for something that is never open to people who are not signed in. New shares are refused,
   * and those from before are the project's to remove.
   */
  publicly?: boolean;
  list(): Promise<Share[]>;
  /**
   * Adds the principal, or changes its role. Call `check` with the shares as they are now, in the same
   * step as the change. Without it, two owners who remove each other at once leave nobody, and somebody
   * who is removed at that moment can still share.
   */
  put(share: Share, check: Check): Promise<void>;
  remove(principal: Principal, check: Check): Promise<void>;
}

/** What `<agent-share>` reads. */
export interface Sharing {
  name: string;
  roles: readonly Role[];
  organization: { id: string; name: string } | null;
  /** What its organization allows, less what the project does not. */
  rules: Rules;
  warning?: string | undefined;
  shares: (Listed & { role: Role })[];
}
export interface Added {
  share: Listed & { role: Role };
  /** To send to them, when they do not have it yet. */
  url: string | null;
  /** The link was sent to them by email as well. */
  emailed?: boolean | undefined;
}

/** Answers one request about who can open an item. `by` has to be allowed to open it already. */
export async function answerSharing(
  directory: Directory,
  request: Request,
  by: Identity,
  item: SharedItem,
): Promise<Response> {
  try {
    return Response.json(await run(directory, request, by, item), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    if (!(error instanceof AccessError)) throw error;
    const { code, message, status } = error;
    return Response.json({ error: { code, message } }, { status });
  }
}

async function run(
  directory: Directory,
  request: Request,
  by: Identity,
  item: SharedItem,
): Promise<Sharing | Listed[] | Added | { removed: true }> {
  if ("agent" in by)
    throw new AccessError("forbidden", "Agents cannot see or change who has access. Ask a person.");
  const { organization } = item;
  if (request.method === "GET") {
    const text = new URL(request.url).searchParams.get("search");
    if (text !== null)
      return item.roles.length === 0
        ? []
        : directory.call("search", { person: by.person.id, organization, text });
    return overview(directory, by, item);
  }

  if (item.roles.length === 0)
    throw new AccessError("forbidden", "You cannot change who has access. Ask an owner.");
  if (!belongs(by, item))
    throw new AccessError("forbidden", "Only members of its organization can share this.");
  // `item.roles` is from now. What follows takes a while, and the request decides how long.
  const rankOf = (shares: readonly Share[]) => {
    const own = roleFrom(shares, by, { sharePublicly: false });
    return own ? ROLES.indexOf(own) : -1;
  };
  const rank = rankOf(await item.list());
  const input = await readChange(request, item);
  const { role } = input;
  if (request.method === "POST" && !(role && item.roles.includes(role)))
    throw new AccessError("invalid", `Choose one of: ${item.roles.join(", ")}.`);
  // Before the invitation, which may be emailed.
  if (role === "owner" && "email" in input)
    throw new AccessError("invalid", "Pick the new owner from the list, not by their address.");
  // An address can be that of somebody who is on the list already, so first find out who it is.
  const { listed, url, emailed }: Omit<Invited, "listed"> & { listed: Listed | null } =
    request.method === "DELETE"
      ? { listed: null, url: null }
      : await whom(directory, by, item, input);
  const principal = listed?.principal ?? ("principal" in input ? input.principal : null);
  const before = await item.list();
  const now = before.find((share) => share.principal === principal);
  const gone = now?.role === "owner" && role !== "owner" ? await whoLeft(directory, before) : [];
  const check: Check = (shares) => {
    if (rankOf(shares) < rank)
      throw new AccessError("forbidden", "Your own access has just changed. Open the page again.");
    const current = shares.find((share) => share.principal === principal);
    // Somebody who may not give a role may not take it away either.
    if (current && !item.roles.includes(current.role))
      throw new AccessError("forbidden", "You cannot change their access. Ask an owner.");
    const isOther = (share: Share) =>
      share.role === "owner" && share.principal !== principal && !gone.includes(share.principal);
    if (current?.role === "owner" && role !== "owner" && !shares.some(isOther))
      throw new AccessError("conflict", "Somebody has to own it. Make another person owner first.");
  };
  check(before);

  if (!listed || !role) {
    if (now) await item.remove(now.principal, check);
    return { removed: true };
  }
  if (listed.principal === "everyone" && role !== item.roles[0])
    throw new AccessError("invalid", `Everyone on the internet can only be ${item.roles[0]}.`);
  if (role === "owner" && listed.kind !== "person")
    throw new AccessError("invalid", "Only one person at a time can be made owner.");
  await item.put({ principal: listed.principal, role }, check);
  return { share: { ...listed, role }, url, emailed };
}

/** The owners who are not in the organization any more, and so cannot open it. */
async function whoLeft(directory: Directory, shares: readonly Share[]): Promise<Principal[]> {
  const principals = shares
    .filter(({ principal, role }) => role === "owner" && principal.startsWith("member:"))
    .map(({ principal }) => principal);
  const listed = await directory.call("describe", { principals });
  return listed.filter((each) => each.organization === null).map(({ principal }) => principal);
}

const belongs = (by: Identity, { organization }: SharedItem) =>
  by.organizations.some(({ id }) => id === organization);

async function overview(directory: Directory, by: Identity, item: SharedItem): Promise<Sharing> {
  // Whoever is from elsewhere can open the item, and does not learn who else can.
  const inside = belongs(by, item);
  const shares = inside ? await item.list() : [];
  const [listed, rules] = await Promise.all([
    directory.call("describe", { principals: shares.map((share) => share.principal) }),
    directory.rules(item.organization),
  ]);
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
}

type Change = { role?: Role | undefined } & ({ principal: Principal } | { email: string });

async function readChange(request: Request, item: SharedItem): Promise<Change> {
  // A form on another site can send neither this type nor our origin.
  const json = /^application\/json\b/i.test(request.headers.get("content-type") ?? "");
  const origin = request.headers.get("origin");
  if (!json || (origin !== null && origin !== new URL(item.url).origin))
    throw new AccessError("forbidden", "Open the page again and share from there.");
  if (request.method !== "POST" && request.method !== "DELETE")
    throw new AccessError("invalid", "Use GET, POST or DELETE.");
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const { principal, email } = body ?? {};
  const role = ROLES.find((each) => each === body?.role);
  if (typeof principal === "string") return { principal: principal as Principal, role };
  if (typeof email === "string" && request.method === "POST") return { email, role };
  throw new AccessError("invalid", "Say whom to share with.");
}

/** Only who belongs to the item's organization, or was invited by it from outside. */
async function whom(
  directory: Directory,
  by: Identity,
  item: SharedItem,
  input: Change,
): Promise<Invited> {
  const { organization } = item;
  if ("email" in input)
    return directory.call("invite", {
      ...{ person: by.person.id, organization, email: input.email },
      ...{ about: item.name, returnTo: item.url },
    });
  const { principal } = input;
  if (principal === "everyone" && item.publicly === false)
    throw new AccessError("forbidden", "This can only be shared with people who sign in.");
  const [listed] = await directory.call("describe", { principals: [principal] });
  if (!listed) throw new AccessError("not_found", "They are no longer here. Search again.");
  const rules = await directory.rules(organization);
  if (principal === "everyone" ? !rules.sharePublicly : listed.organization !== organization)
    throw new AccessError(
      "forbidden",
      principal === "everyone"
        ? "Your organization does not allow opening things to the internet. Ask an admin."
        : "They do not belong to the organization of this item. Type their email address instead.",
    );
  if (listed.kind === "invite" && !rules.shareOutside)
    throw new AccessError(
      "forbidden",
      "Your organization does not allow sharing with people outside it. Ask an admin.",
    );
  return { listed, url: null };
}
