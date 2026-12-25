import { agentAccess } from "@agent-access/client";
import {
  type Browser as AccessBrowser,
  location,
  World,
} from "../../../packages/core/test/support.ts";
import { createNotes } from "../src/app.tsx";
import { openStore } from "../src/store.ts";

export const ORIGIN = "https://notes.example.com";

/** Agent Access and the notes, with one clock and no network between them. */
export async function start(options: Parameters<typeof World.start>[0] = {}) {
  const world = await World.start(options);
  const olive = await world.operator();
  const project = await world.project(olive, "Notes");
  let reachable = true;
  const people = agentAccess({
    ...{ origin: ORIGIN, resource: `${ORIGIN}/mcp`, scopes: ["read", "write"] },
    settings: { url: world.config.appOrigin, id: project.id, secret: project.secret },
    now: () => world.ports.clock.getTime(),
    fetch: (input, init) => {
      if (!reachable) return Promise.reject(new TypeError("fetch failed"));
      const { pathname, search } = new URL(String(input));
      return world.fetch(pathname + search, init);
    },
  });
  const store = openStore(":memory:");
  const notes = createNotes({ people, store, origin: ORIGIN, shareScript: "" });
  return {
    ...{ world, olive, project, people, store, notes },
    wait(minutes: number) {
      world.ports.clock = new Date(world.ports.clock.getTime() + minutes * 60_000);
    },
    connection(works: boolean) {
      reachable = works;
    },
    visitor: (at?: AccessBrowser) => new Visitor(notes, at),
  };
}

/** A browser on the notes, which may be signed in to Agent Access too. */
export class Visitor {
  readonly cookies = new Map<string, string>();
  readonly #notes: (request: Request) => Promise<Response>;
  readonly #access?: AccessBrowser;
  constructor(notes: (request: Request) => Promise<Response>, access?: AccessBrowser) {
    this.#notes = notes;
    this.#access = access;
  }

  async send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("cookie", [...this.cookies].map((pair) => pair.join("=")).join("; "));
    const response = await this.#notes(new Request(new URL(path, ORIGIN), { ...init, headers }));
    for (const cookie of response.headers.getSetCookie()) {
      const [, name = "", value = ""] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    return response;
  }

  /** Follows redirects from one server to the other, as a browser does. */
  async open(path: string): Promise<{ url: string; status: number; text: string }> {
    let url = new URL(path, ORIGIN);
    for (let hops = 0; hops < 10; hops++) {
      const here = url.origin === ORIGIN;
      if (!here && !this.#access) return { url: url.href, status: 0, text: "" };
      const target = url.pathname + url.search;
      const response = here
        ? await this.send(target)
        : ((await this.#access?.send(target)) as Response);
      if (![302, 303].includes(response.status))
        return { url: url.href, status: response.status, text: await response.text() };
      url = new URL(location(response), url);
    }
    throw new Error(`Too many redirects, last to ${url.href}`);
  }

  post(path: string, form: Record<string, string>, origin = ORIGIN) {
    return this.send(path, {
      method: "POST",
      body: new URLSearchParams(form),
      headers: { origin },
    });
  }

  /** What the share dialog sends. */
  async share<Answer = { error: { code: string; message: string } }>(
    note: string,
    method: "GET" | "POST" | "DELETE",
    body?: object | string,
    headers: Record<string, string> = { origin: ORIGIN, "content-type": "application/json" },
  ): Promise<Answer> {
    const search = typeof body === "string" ? `?search=${encodeURIComponent(body)}` : "";
    const response = await this.send(`/notes/${note}/sharing${search}`, {
      method,
      headers: method === "GET" ? {} : headers,
      body: typeof body === "object" ? JSON.stringify(body) : undefined,
    });
    return (await response.json()) as Answer;
  }

  /** Creates a note and returns its id. */
  async note(organization: string, title = "Plan"): Promise<string> {
    const response = await this.post("/notes", { title, organization });
    return location(response).split("/").at(-1) ?? "";
  }
}
