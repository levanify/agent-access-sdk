/** What a list of shares lets somebody do. Nothing here asks anybody. */
import { type Identity, type Principal, ROLES, type Role, type Rules } from "./api.ts";
import type { Share } from "./types.ts";

/**
 * `roleOf` for inside a transaction, where nothing can be waited for. Ask for the identity and the
 * rules of the item's organization before it, and read the shares in it.
 */
export function roleFrom(
  shares: readonly Share[],
  identity: Identity | null,
  { sharePublicly }: Pick<Rules, "sharePublicly">,
): Role | null {
  const mine = new Set<Principal>(identity?.principals);
  if (sharePublicly) mine.add("everyone");
  return strongest(shares.filter(({ principal }) => mine.has(principal)));
}

const rank = (role: Role) => ROLES.indexOf(role);
const strongest = (shares: readonly Share[]): Role | null =>
  shares.reduce<Role | null>(
    (best, { role }) => (best && rank(best) >= rank(role) ? best : role),
    null,
  );

const TRACE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const isTrace = (text: string): boolean => TRACE.test(text);
/** Agent Kit gives each call a trace, so that what both say about it can be joined. */
export function traceOf(request: Request): string | null {
  const trace = request.headers.get("x-kit-trace");
  return trace && isTrace(trace) ? trace.toLowerCase() : null;
}
