/** Who may open which note. Pages and agents both ask here. */
import type { Role } from "@agent-access/client";
import { type Identity, People } from "@agent-access/client/effect";
import { NotFound } from "@agent-kit/product/effect";
import { Context, Effect } from "effect";
import type { Store } from "./store.ts";

export class Notes extends Context.Service<Notes, Store>()("example-notes/Notes") {}

/** Fails the same way for a note that is not there and for one that is not shared. */
export const open = Effect.fn("open")(function* (id: string, who: Identity | null) {
  const store = yield* Notes;
  const people = yield* People;
  const note = store.find(id);
  const role: Role | null =
    note &&
    (yield* people.roleOf({ organization: note.organization, shares: store.shares(id) }, who));
  if (!note || !role)
    return yield* new NotFound({ message: "This note is not here, or not shared with you." });
  return { note, role };
});
