/** Shared notes: a small project that leaves people, sign-in, sharing and credits to Agent Access. */
import type { People as PeopleOfPromises, Principal, Role } from "@agent-access/client";
import {
  answerSharing,
  enterAgent,
  type Identity,
  layerFrom,
  People,
} from "@agent-access/client/effect";
import {
  type Ask,
  httpApp,
  mcpRoute,
  type No,
  NotAllowed,
  newId,
  respond,
  route,
  SignedOut,
  webHandler,
} from "@agent-kit/product/effect";
import { Effect, Layer } from "effect";
import { notesProduct } from "./agents.ts";
import { Notes, open } from "./notes.ts";
import { Home, mayWrite, NotPossible, OneNote, TIDY_CREDITS } from "./pages.tsx";
import type { Store } from "./store.ts";

const ROLES = ["viewer", "editor", "owner"] as const satisfies Role[];

const html = (page: object, status = 200) =>
  new Response(`<!doctype html>${page}`, {
    ...{ status, headers: { "content-type": "text/html; charset=UTF-8" } },
  });
const to = (location: string) => new Response(null, { status: 303, headers: { location } });
const text = (form: FormData, name: string) => String(form.get(name));

/** What goes wrong at a page is a page too. */
const page =
  <R,>(answer: (ask: Ask) => Effect.Effect<Response, No, R>) =>
  (ask: Ask): Effect.Effect<Response, No, R> =>
    Effect.catch(answer(ask), (error) =>
      error._tag === "Respond" || !("status" in error)
        ? Effect.fail(error)
        : Effect.succeed(html(<NotPossible message={error.message} />, error.status)),
    );

const home = Effect.fn("home")(function* ({ request }: Ask) {
  const people = yield* People;
  const who = yield* people.who(request);
  if (!who) return people.ask(request);
  return html(<Home who={who} notes={(yield* Notes).listFor(who.principals)} />);
});

const showNote = Effect.fn("showNote")(function* ({ request, params: { note: id = "" } }: Ask) {
  const people = yield* People;
  const who = yield* people.who(request);
  const { note, role } = yield* open(id, who).pipe(
    // Perhaps it is shared with them, once they say who they are.
    Effect.catchTag(
      "NotFound",
      Effect.fnUntraced(function* (error) {
        return who ? yield* error : yield* respond(people.ask(request));
      }),
    ),
  );
  return html(<OneNote note={note} role={role} who={who} />);
});

/** What people send. `origin` is where our own pages are. */
const forms = (origin: string) => {
  const sender = Effect.fn("sender")(function* ({ request, header }: Ask) {
    if (header("origin") !== origin)
      return yield* new NotAllowed({ message: "Open the page again." });
    const who = yield* (yield* People).who(request);
    return who ?? (yield* new SignedOut({ message: "Sign in first." }));
  });
  const edit = Effect.fn("edit")(function* (ask: Ask) {
    const who = yield* sender(ask);
    const { note, role } = yield* open(ask.params.note ?? "", who);
    if (!mayWrite(role)) return yield* new NotAllowed({ message: "You can only read this note." });
    return { who, note };
  });

  const create = Effect.fn("create")(function* (ask: Ask) {
    const who = yield* sender(ask);
    const form = yield* ask.form;
    const organization = who.organizations.find(({ id }) => id === form.get("organization"));
    if (!organization)
      return yield* new NotAllowed({ message: "You are not in that organization." });
    const owner: Principal = `member:${organization.id}:${who.person.id}`;
    const { id } = (yield* Notes).create(
      { organization: organization.id, title: text(form, "title"), body: "" },
      owner,
    );
    return to(`/notes/${id}`);
  });

  const save = Effect.fn("save")(function* (ask: Ask) {
    const { note } = yield* edit(ask);
    (yield* Notes).write(note.id, text(yield* ask.form, "body"));
    return to(`/notes/${note.id}`);
  });

  /** Work that costs something: credits are held first, and what it came to is taken after. */
  const tidy = Effect.fn("tidy")(function* (ask: Ask) {
    const { who, note } = yield* edit(ask);
    const { credits } = yield* People;
    const held = yield* credits?.reserve({
      ...{ organization: note.organization, person: who.person.id, credits: TIDY_CREDITS },
      ...{ reference: yield* newId, what: `Tidied ${note.title}`, minutes: 5 },
    }) ?? Effect.succeed(null);
    const body = text(yield* ask.form, "body");
    (yield* Notes).write(note.id, body.replace(/[ \t]+/g, " ").trim());
    if (held) yield* credits?.settle({ id: held.id, credits: TIDY_CREDITS }) ?? Effect.void;
    return to(`/notes/${note.id}`);
  });
  return [
    route("POST", "/notes", page(create)),
    route("POST", "/notes/:note", page(save)),
    route("POST", "/notes/:note/tidy", page(tidy)),
  ] as const;
};

/** For the share dialog. */
const sharing = (origin: string) =>
  Effect.fn("sharing")(function* ({ request, params: { note: id = "" } }: Ask) {
    const people = yield* People;
    const store = yield* Notes;
    const who: Identity =
      (yield* people.who(request)) ??
      (yield* new SignedOut({ message: "Sign in again, then share." }));
    const { note, role } = yield* open(id, who);
    return yield* answerSharing(people, request, who, {
      name: note.title,
      url: `${origin}/notes/${note.id}`,
      organization: note.organization,
      roles: role === "owner" ? ROLES : role === "editor" ? ROLES.slice(0, 2) : [],
      list: Effect.sync(() => store.shares(note.id)),
      // Nothing else runs between the two, because neither waits.
      put: Effect.fnUntraced(function* (share, check) {
        yield* Effect.fromResult(check(store.shares(note.id)));
        store.share(note.id, share);
      }),
      remove: Effect.fnUntraced(function* (principal, check) {
        yield* Effect.fromResult(check(store.shares(note.id)));
        store.unshare(note.id, principal);
      }),
    });
  });

const appAt = (origin: string, shareScript: string) =>
  httpApp({
    // The pages for signing in and out, and what tells agents how to.
    before: ({ request }) => Effect.flatMap(People, (people) => people.handle(request)),
    routes: [
      mcpRoute(notesProduct, {
        path: "/mcp/:below?",
        by: ({ request }) => enterAgent(request),
      }),
      route("GET", "/share.js", () =>
        Effect.sync(
          () => new Response(shareScript, { headers: { "content-type": "text/javascript" } }),
        ),
      ),
      route("GET", "/", page(home)),
      route("GET", "/notes/:note", page(showNote)),
      ...forms(origin),
      route(["GET", "POST", "DELETE"], "/notes/:note/sharing", sharing(origin)),
    ],
    refusals: notesProduct.refusals,
  });

export function createNotes(options: {
  people: PeopleOfPromises;
  store: Store;
  origin: string;
  /** `@agent-access/client/share-element`, bundled for the browser. */
  shareScript: string;
}): (request: Request) => Promise<Response> {
  const { people, store, origin, shareScript } = options;
  const services = Layer.merge(layerFrom(people, ["read", "write"]), Layer.succeed(Notes, store));
  return Effect.runSync(Effect.provide(webHandler(appAt(origin, shareScript)), services));
}
