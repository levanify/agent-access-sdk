/** Ann proves that an address is hers, while whoever claimed it first is in the middle of something. */
import { agentAccess, type People } from "@agent-access/client";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { Sql } from "../src/index.ts";
import {
  agentTokens,
  askConsent,
  Browser,
  base64url,
  connectAgent,
  idOf,
  interruptible,
  join,
  location,
  organization,
  type Project,
  registerAgent,
  shown,
  World,
} from "./support.ts";

const MINUTE = 60_000;
const PASSWORD = "a long password";

/** Keeps the cookies of a product's own pages. */
class Visitor {
  readonly #cookies = new Map<string, string>();
  readonly #people: People;
  constructor(people: People) {
    this.#people = people;
  }
  #request(url: string) {
    const cookie = [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    return new Request(url, { headers: { cookie } });
  }
  async open(url: string) {
    const answer = await this.#people.handle(this.#request(url));
    for (const line of answer?.headers.getSetCookie() ?? []) {
      const [name = "", value = ""] = line.split(";")[0]?.split(/=(.*)/s) ?? [];
      this.#cookies.set(name, value);
    }
    return answer ?? new Response(null, { status: 404 });
  }
  who = (origin: string) => this.#people.who(this.#request(origin));
}

export function takingBack(database: () => Sql) {
  describe("while an account is taken back", () => {
    let world: World;
    let mia: Browser;
    let olive: Browser;
    let ours: string;
    let other: string;
    let boards: Project;
    let gap: ReturnType<typeof interruptible>;
    let asked: string[] = [];

    beforeAll(async () => {
      gap = interruptible(database());
      world = await World.start({}, gap.db);
      olive = await world.operator();
      [ours, other] = [await organization(olive, "Ours"), await organization(olive, "Theirs")];
      boards = await world.project("Notes");
      mia = await join(olive, ours, { name: "Max", email: "max@example.com", role: "admin" });
    }, 60_000);

    let count = 0;
    /** Two links for one address: from a colleague, and from the operator, who vouches for it. */
    const claimed = async () => {
      const email = `ann${++count}@example.com`;
      const from = async (by: Browser, organization: string) =>
        shown(await by.submit(`/organizations/${organization}/people`, "invite", { email }));
      const [first, proof] = [await from(mia, ours), await from(olive, other)];
      const [fake, ann] = [new Browser(world), new Browser(world)];
      const accept = () => fake.post(first, { name: "Not Ann", password: PASSWORD });
      const proves = async () => {
        const answer = await ann.post(proof, { name: "Ann", password: "the real one's" });
        expect(answer.status).toBe(303);
      };
      return { fake, ann, accept, proves };
    };
    const signedIn = async () => {
      const both = await claimed();
      expect((await both.accept()).status).toBe(303);
      return both;
    };
    const key = { do: "key", name: "Kept", organization: "", scope: ["read"] };
    const works = (token: string) =>
      world.call(boards, "agent", { token }).then(
        () => true,
        () => false,
      );

    test("a key that is being made is not stored", async () => {
      const { fake, ann, proves } = await signedIn();
      gap.before("INSERT INTO connections", proves);
      expect((await fake.post("/agents", { ...key, project: boards.id })).status).toBe(409);
      expect(gap.happened()).toBe(true);
      expect(await ann.page("/agents")).not.toContain("Kept");
    });

    test("nor one by whoever was still signed in when the request came", async () => {
      const { fake, ann, proves } = await signedIn();
      gap.before("JOIN auth_user p ON p.id = s.user_id", proves);
      const answer = await fake.post("/agents", { ...key, project: boards.id });
      expect(gap.happened()).toBe(true);
      expect(answer.status).toBe(303);
      expect(location(answer)).toContain("/signin");
      expect(await ann.page("/agents")).not.toContain("Kept");
    });

    test("an app that is being allowed is not connected", async () => {
      const { fake, ann, proves } = await signedIn();
      const client = await registerAgent(world, { client_name: "Kept" });
      const { request } = await askConsent(fake, client, { resource: boards.resource });
      gap.before("INSERT INTO connections", proves);
      const form = { request, scope: ["read"], organization: "", answer: "allow" };
      expect((await fake.post("/oauth2/consent", form)).status).toBe(409);
      expect(gap.happened()).toBe(true);
      expect(await ann.page("/agents")).not.toContain("Kept");
    });

    test("an app gets nothing that works, also when Ann allows the same one later", async () => {
      const { fake, ann, proves } = await signedIn();
      const client = await registerAgent(world);
      const scope = ["read", "offline_access"];
      gap.before("INSERT INTO auth_oauth_refresh_token", proves);
      const old = await connectAgent(fake, boards, "", scope, client);
      expect(gap.happened()).toBe(true);
      const { access_token: hers } = await connectAgent(ann, boards, "", scope, client);
      expect(await works(hers)).toBe(true);
      expect(await works(old.access_token)).toBe(false);
      const refreshed = await world.fetch("/oauth2/token", {
        method: "POST",
        body: new URLSearchParams({
          ...{ client_id: client, grant_type: "refresh_token", resource: boards.resource },
          refresh_token: old.refresh_token ?? "",
        }),
      });
      expect(refreshed.status).toBe(400);
    });

    test("a link that did not work because the database failed still works afterwards", async () => {
      const { fake, ann } = await signedIn();
      const person = await idOf(fake, boards);
      const link = shown(await olive.submit("/server/people", "link", { person }));
      const choose = () => ann.post(link, { password: "the real one's" });
      gap.before("SET signed_out_at", () => Promise.reject(new Error("the database is gone")));
      expect((await choose()).status).toBe(500);
      expect((await fake.send("/account")).status).toBe(200);
      const [first, second] = await Promise.all([choose(), choose()]);
      expect([first.status, second.status].sort()).toEqual([303, 404]);
      expect((await fake.send("/account")).status).toBe(303);
    });

    const renewal = async (client: string, refresh_token: string) => {
      const answer = await world.fetch("/oauth2/token", {
        method: "POST",
        body: new URLSearchParams({
          ...{ client_id: client, grant_type: "refresh_token", resource: boards.resource },
          refresh_token,
        }),
      });
      const tokens = (await answer.json()) as { refresh_token?: string };
      return { status: answer.status, ...tokens };
    };
    const renew = (client: string, token = "") =>
      agentTokens(world, client, {
        ...{ grant_type: "refresh_token", refresh_token: token, resource: boards.resource },
      });
    test.each(["exchanges its code", "renews its token"])(
      "an app that %s in that moment has nothing to go on with, also while Ann allows the same one",
      async (what) => {
        const { fake, ann, proves } = await signedIn();
        const client = await registerAgent(world);
        const scope = ["read", "offline_access"];
        const moment = "INSERT INTO auth_oauth_refresh_token";
        const isRenewed = what === "renews its token";
        if (!isRenewed) gap.before(moment, proves);
        let kept = await connectAgent(fake, boards, "", scope, client);
        if (isRenewed) {
          gap.before(moment, proves);
          kept = { client, ...(await renew(client, kept.refresh_token)) };
        }
        expect(gap.happened()).toBe(true);

        const allows = () => connectAgent(ann, boards, "", scope, client);
        gap.before(moment, allows);
        const again = await renew(client, kept.refresh_token);
        const hers = await allows();
        expect(await works(hers.access_token)).toBe(true);
        expect(await works(again.access_token ?? "")).toBe(false);
        const { access_token: later = "" } = await renew(client, again.refresh_token);
        expect(await works(later)).toBe(false);
        expect(kept.error).toBe("invalid_grant");
      },
    );

    test.each(["an invitation", "a link"])(
      "apps that renew their tokens all the time do not keep Ann from it with %s, and all end",
      async (way) => {
        const { fake, ann, proves } = await signedIn();
        const person = await idOf(fake, boards);
        const link = shown(await olive.submit("/server/people", "link", { person }));
        const usesLink = async () => {
          const answer = await ann.post(link, { password: "the real one's" });
          expect(answer.status).toBe(303);
        };
        const client = await registerAgent(world);
        const scope = ["read", "offline_access"];
        const apps = await Promise.all(
          Array.from({ length: 12 }, () => connectAgent(fake, boards, "", scope, client)),
        );
        let proved = false;
        let renewed = 0;
        const goOn = async (token = ""): Promise<number> => {
          const { status, refresh_token } = await renewal(client, token);
          if (status !== 200) return status;
          if (!proved) renewed++;
          return goOn(refresh_token);
        };
        const ends = Promise.all(apps.map(({ refresh_token }) => goOn(refresh_token)));
        await vi.waitFor(() => expect(renewed).toBeGreaterThan(24), 10_000);
        await (way === "a link" ? usesLink() : proves());
        proved = true;
        expect(new Set(await ends)).toEqual(new Set([400]));
        expect((await ann.send("/account")).status).toBe(200);
      },
    );

    test("nor has an app that is removed while it renews its token", async () => {
      const { client, refresh_token } = await connectAgent(mia, boards, ours);
      const id = /name="id" value="(con_\w+)"/.exec(await mia.page("/agents"))?.[1] ?? "";
      gap.before("INSERT INTO auth_oauth_refresh_token", () =>
        mia.submit("/agents", "remove", { id }),
      );
      expect((await renew(client, refresh_token)).error).toBe("invalid_grant");
      expect(gap.happened()).toBe(true);
      expect((await renew(client, refresh_token)).access_token).toBeUndefined();
    });

    test("whoever is accepting an invitation is not signed in", async () => {
      const { fake, ann, accept, proves } = await claimed();
      gap.before("INSERT INTO auth_session", proves);
      const answer = await accept();
      expect(gap.happened()).toBe(true);
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(fake.cookies.size).toBe(0);
      expect((await ann.send("/account")).status).toBe(200);
    });

    /** Boards as our client makes it: it asks for the tokens, and then for the identity. */
    const product = (
      between: () => Promise<void>,
      answered: (answer: Response) => Response | Promise<Response> = (answer) => answer,
    ) => {
      const { appOrigin: url } = world.config;
      const { origin, resource, id, secret } = boards;
      asked = [];
      const people = agentAccess({
        settings: { url, id, secret },
        ...{ origin, resource, scopes: ["read"], now: () => world.ports.clock.getTime() },
        fetch: async (to, init) => {
          const path = String(to).slice(url.length);
          asked.push(path);
          if (path === "/v1/identity" && asked.includes("/oauth2/token")) await between();
          return answered(await world.fetch(path, init));
        },
      });
      return new Visitor(people);
    };
    const enter = async (visitor: Visitor, browser: Browser) => {
      const begun = await visitor.open(`${boards.origin}/access/signin`);
      const at = location(begun).slice(world.config.appOrigin.length);
      return visitor.open(location(await browser.send(at)));
    };

    /** As older servers answer, which do not say in the token which sign-out it is after. */
    const older = async (answer: Response) => {
      const sent = await answer.text();
      const again = (text: string) => new Response(text, answer);
      if (!sent.includes("id_token")) return again(sent);
      const tokens = JSON.parse(sent) as { id_token: string };
      const [head, body = "", signature] = tokens.id_token.split(".");
      const claims = JSON.parse(atob(body.replaceAll("-", "+").replaceAll("_", "/"))) as object;
      expect(claims).toHaveProperty("signed_out_at");
      const rest = { ...claims, signed_out_at: undefined };
      const id_token = [head, base64url(new TextEncoder().encode(JSON.stringify(rest))), signature];
      return again(JSON.stringify({ ...tokens, id_token: id_token.join(".") }));
    };
    const enterWhile = async (answered?: typeof older) => {
      const { fake, ann, proves } = await signedIn();
      let proved = false;
      const visitor = product(async () => {
        if (!proved) await proves();
        proved = true;
      }, answered);
      await enter(visitor, fake);
      expect(proved).toBe(true);
      return { visitor, ann };
    };

    test("a sign-in at a product that was under way ends at once, and Ann's does not", async () => {
      const { visitor, ann } = await enterWhile();
      expect(await visitor.who(boards.origin)).toBeNull();
      const hers = product(async () => {});
      await enter(hers, ann);
      expect(await hers.who(boards.origin)).toMatchObject({ person: { confirmed: true } });
    });

    test("a product that does not hear it from the token lets it end soon", async () => {
      const { visitor, ann } = await enterWhile(older);
      expect(await visitor.who(boards.origin)).not.toBeNull();
      const { clock } = world.ports;
      try {
        // A minute until the real time is told, and one more for what the product remembers.
        world.ports.clock = new Date(clock.getTime() + 2 * MINUTE + 1000);
        expect(await visitor.who(boards.origin)).toBeNull();
        const hers = product(async () => {}, older);
        await enter(hers, ann);
        expect(await hers.who(boards.origin)).toMatchObject({ person: { confirmed: true } });
      } finally {
        world.ports.clock = clock;
      }
    });

    test("nothing is left of twenty requests at the same time", async () => {
      for (let round = 0; round < 3; round++) {
        const { fake, ann, proves } = await signedIn();
        const making = Array.from({ length: 20 }, async (_, at) => {
          // Some begin before the proof, some in the middle of it.
          await new Promise((resolve) => setTimeout(resolve, at * 3));
          return fake.post("/agents", { ...key, project: boards.id });
        });
        const [answers] = await Promise.all([Promise.all(making), proves()]);
        const keys = await Promise.all(
          answers.map(async (answer) => (answer.status === 200 ? shown(await answer.text()) : "")),
        );
        expect(await Promise.all(keys.filter(Boolean).map(works))).not.toContain(true);
        expect(await ann.page("/agents")).not.toContain("Kept");
      }
    }, 60_000);
  });
}
