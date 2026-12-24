/** Shared notes: a small project that leaves people, sign-in, sharing and credits to Agent Access. */
import {
  type Access,
  AccessError,
  answerSharing,
  createAgents,
  createSignIn,
  type Identity,
  type Principal,
  type Role,
} from "@agent-access/client";
import { Hono } from "hono";
import { html } from "hono/html";
import type { Child } from "hono/jsx";
import { answerAgent } from "./mcp.ts";
import type { Note, Store } from "./store.ts";

const ROLES = ["viewer", "editor", "owner"] as const satisfies Role[];
const TIDY_CREDITS = 0.5;

export interface Notes {
  store: Store;
  /** Fails the same way for a note that is not there and for one that is not shared. */
  open(id: string, who: Identity | null): Promise<{ note: Note; role: Role }>;
}

export function createNotes(options: {
  access: Access;
  store: Store;
  origin: string;
  /** `@agent-access/client/share-element`, bundled for the browser. */
  shareScript: string;
}) {
  const { access, store, origin, shareScript } = options;
  const signIn = createSignIn({ access, origin });
  const agents = createAgents({ access, resource: `${origin}/mcp`, scopes: ["read", "write"] });
  const notes: Notes = {
    store,
    async open(id, who) {
      const note = store.find(id);
      const role =
        note &&
        (await access.roleOf({ organization: note.organization, shares: store.shares(id) }, who));
      if (!role)
        throw new AccessError("not_found", "This note is not here, or not shared with you.");
      return { note, role };
    },
  };

  const app = new Hono();
  app.use(async (c, next) => {
    const answer = agents.metadata(c.req.raw) ?? (await signIn.handle(c.req.raw));
    return answer ?? next();
  });
  app.on(["GET", "POST", "DELETE"], ["/mcp", "/mcp/*"], (c) =>
    answerAgent(notes, agents, c.req.raw),
  );
  app.get("/share.js", (c) => c.body(shareScript, 200, { "content-type": "text/javascript" }));

  app.get("/", async (c) => {
    const who = await signIn.who(c.req.raw);
    if (!who) return signIn.ask(c.req.raw);
    return c.html(
      <Page title="Notes" who={who}>
        <ul>
          {store.listFor(who.principals).map((note) => (
            <li>
              <a href={`/notes/${note.id}`}>{note.title}</a>
            </li>
          ))}
        </ul>
        {who.organizations.length > 0 && (
          <form method="post" action="/notes">
            <input name="title" aria-label="Title" placeholder="Title" required />
            <select name="organization" aria-label="Organization">
              {who.organizations.map(({ id, name }) => (
                <option value={id}>{name}</option>
              ))}
            </select>
            <button type="submit">New note</button>
          </form>
        )}
      </Page>,
    );
  });

  /** Whoever sent a form of ours. */
  async function sender(request: Request): Promise<Identity> {
    if (request.headers.get("origin") !== origin)
      throw new AccessError("forbidden", "Open the page again.");
    const who = await signIn.who(request);
    if (!who) throw new AccessError("unauthorized", "Sign in first.");
    return who;
  }

  app.post("/notes", async (c) => {
    const who = await sender(c.req.raw);
    const form = await c.req.formData();
    const organization = who.organizations.find(({ id }) => id === form.get("organization"));
    if (!organization) throw new AccessError("forbidden", "You are not in that organization.");
    const owner: Principal = `member:${organization.id}:${who.person.id}`;
    const title = String(form.get("title"));
    const { id } = store.create({ organization: organization.id, title, body: "" }, owner);
    return c.redirect(`/notes/${id}`, 303);
  });

  app.get("/notes/:id", async (c) => {
    const who = await signIn.who(c.req.raw);
    try {
      const { note, role } = await notes.open(c.req.param("id"), who);
      const writes = role === "editor" || role === "owner";
      return c.html(
        <Page title={note.title} who={who}>
          {who && <agent-share src={`/notes/${note.id}/sharing`} />}
          <form method="post">
            <textarea name="body" rows={8} aria-label="Text" readonly={!writes}>
              {note.body}
            </textarea>
            {writes && (
              <p>
                <button type="submit">Save</button>{" "}
                <button type="submit" formaction={`/notes/${note.id}/tidy`}>
                  Tidy up ({TIDY_CREDITS} credits)
                </button>
              </p>
            )}
          </form>
        </Page>,
      );
    } catch (error) {
      // Perhaps it is shared with them, once they say who they are.
      if (error instanceof AccessError && error.code === "not_found" && !who)
        return signIn.ask(c.req.raw);
      throw error;
    }
  });

  async function edit(request: Request, id: string) {
    const who = await sender(request);
    const { note, role } = await notes.open(id, who);
    if (role !== "editor" && role !== "owner")
      throw new AccessError("forbidden", "You can only read this note.");
    return { who, note };
  }
  app.post("/notes/:id", async (c) => {
    const { note } = await edit(c.req.raw, c.req.param("id"));
    store.write(note.id, String((await c.req.formData()).get("body")));
    return c.redirect(`/notes/${note.id}`, 303);
  });

  /** Work that costs something: credits are held first, and what it came to is taken after. */
  app.post("/notes/:id/tidy", async (c) => {
    const { who, note } = await edit(c.req.raw, c.req.param("id"));
    const { id } = await access.call("reserve", {
      ...{ organization: note.organization, person: who.person.id, credits: TIDY_CREDITS },
      ...{ reference: crypto.randomUUID(), what: `Tidied ${note.title}`, minutes: 5 },
    });
    const body = String((await c.req.formData()).get("body"));
    store.write(note.id, body.replace(/[ \t]+/g, " ").trim());
    await access.call("settle", { id, credits: TIDY_CREDITS });
    return c.redirect(`/notes/${note.id}`, 303);
  });

  app.all("/notes/:id/sharing", async (c) => {
    const who = await signIn.who(c.req.raw);
    if (!who) throw new AccessError("unauthorized", "Sign in again, then share.");
    const { note, role } = await notes.open(c.req.param("id"), who);
    return answerSharing(access, c.req.raw, who, {
      name: note.title,
      url: `${origin}/notes/${note.id}`,
      organization: note.organization,
      roles: role === "owner" ? ROLES : role === "editor" ? ROLES.slice(0, 2) : [],
      list: async () => store.shares(note.id),
      put: async (share) => void store.share(note.id, share),
      remove: async (principal) => void store.unshare(note.id, principal),
    });
  });

  app.onError((error, c) => {
    if (!(error instanceof AccessError)) throw error;
    const { code, message, status } = error;
    if (c.req.path.endsWith("/sharing")) return c.json({ error: { code, message } }, status);
    return c.html(
      <Page title="Not possible" who={null}>
        <p role="alert">{message}</p>
        <a href="/">Your notes</a>
      </Page>,
      status,
    );
  });
  return (request: Request) => Promise.resolve(app.fetch(request));
}

function Page({ title, who, children }: { title: string; who: Identity | null; children: Child }) {
  return html`<!doctype html>${(
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        <link rel="icon" href="data:," />
        <style>
          {
            ":root{color-scheme:light dark}body{max-width:40rem;margin:3rem auto;padding:0 1rem;font:1rem/1.5 system-ui}textarea{width:100%;box-sizing:border-box;margin-top:1rem;font:inherit}"
          }
        </style>
        <script type="module" src="/share.js" />
      </head>
      <body>
        <h1>{title}</h1>
        {children}
        {who && (
          <form method="post" action="/access/signout">
            <p>
              <a href="/">Notes</a> · {who.person.name} <button type="submit">Sign out</button>
            </p>
          </form>
        )}
      </body>
    </html>
  )}`;
}
