/** Writes down what the server answers, without what is new each time, so that two runs can be compared. */
import { createHash } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import type { World } from "./support.ts";

const ID = /\b(org|usr|project|grp|inv|con|use|crd|manual)_[0-9a-z]{20}\b/g;
const TOKEN = /\b(invite|signin|secret|aak|kit|pass)_[0-9a-z]{40}\b/g;
/** What better-auth and `crypto` made: client ids, codes, hashes. The prints of our own scripts stay. */
const RANDOM =
  /(?<![\w-])(?!sha256-)(?:(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{24,}|(?=[\w-]*[a-z])(?=[\w-]*[A-Z])[\w-]{32,})(?![\w-])/g;

export function transcript() {
  const lines: string[] = [];
  const seen = new Map<string, string>();
  const nth = (kind: string) => (text: string, prefix: string) => {
    const known = seen.get(text);
    if (known) return known;
    const count = [...seen.values()].filter((name) => name.startsWith(`${prefix}_`)).length;
    const name = `${prefix}_${kind}${count + 1}`;
    seen.set(text, name);
    return name;
  };
  const plain = (text: string) =>
    text
      .replace(ID, nth("#"))
      .replace(TOKEN, nth("token"))
      .replace(/nonce(="|-)[\w+/=]{24}/g, "nonce$1…")
      .replace(/<(style|script)([^>]*)>([\s\S]*?)<\/\1>/g, (_, tag, more, text) => {
        const print = createHash("sha256").update(text).digest("hex").slice(0, 12);
        return `<${tag}${more}>${print}</${tag}>`;
      })
      .replace(/\b(exp|iat|ba_iat|ba_pl)=\d+/g, "$1=…")
      .replace(/\bsig=[\w%.~+/=-]+/g, "sig=…")
      // The same inside an address that is itself a value.
      .replace(/%26sig%3D(?:(?!%26)[\w%.~-])+/g, "%26sig%3D…")
      .replace(/:\d\d\.\d{3}Z/g, ":…Z");
  const add = (...text: string[]) => void lines.push(...text);
  return {
    add,
    plain,
    async answer(name: string, response: Response) {
      add(`\n### ${name}`, String(response.status));
      const headers = [...response.headers].filter(([key]) => key !== "set-cookie");
      for (const [key, value] of headers) add(plain(`${key}: ${value}`).replace(RANDOM, "…"));
      for (const cookie of response.headers.getSetCookie())
        add(
          `set-cookie: ${cookie.replace(/=[^;]+/, (value) => (value.length > 4 ? "=…" : value))}`,
        );
      const text = await response.text();
      // One tag on each line, so that a difference is easy to see.
      if (text) add("", plain(text).replaceAll("><", ">\n<").replace(RANDOM, "…"));
    },
    text: () => `${lines.join("\n")}\n`,
  };
}
export type Transcript = ReturnType<typeof transcript>;

export const START = new Date("2026-06-15T10:00:00.000Z");
/** The time goes on a little with each look, so that nothing happens at the same moment. */
export function ticking({ ports }: World) {
  let at = 0;
  ports.now = () => new Date(ports.clock.getTime() + at++);
}

export const HOSTILE = `<b onclick="x">&amp; 'O' </script>`;
export const EVIL = "https://evil.example";
export const basic = ({ id, secret }: { id: string; secret: string }) =>
  `Basic ${btoa(`${id}:${secret}`)}`;

export const same = (name: string, text: string) =>
  expect(text).toMatchFileSnapshot(`held/${name}.txt`);
/** For a file of tests that hold answers. Its log is held too, under this name. */
export function held(log: string) {
  const said: unknown[][] = [];
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: START });
    // Lists are in the order of ids. These begin with a number that grows, so it is the same each time.
    const random = crypto.getRandomValues.bind(crypto);
    let made = 0;
    vi.spyOn(crypto, "getRandomValues").mockImplementation((into) => {
      random(into);
      if (into instanceof Uint8Array && into.length === 20)
        into.set([36 ** 3, 36 ** 2, 36, 1].map((step) => Math.floor(made / step) % 36));
      made++;
      return into;
    });
    vi.stubGlobal("fetch", async () => Response.json({ url: "https://checkout.stripe.com/c/1" }));
    vi.spyOn(console, "error").mockImplementation((...given) => void said.push(given));
  });
  afterAll(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  return () =>
    test("what the server wrote into its log meanwhile", async () => {
      const { plain } = transcript();
      // better-auth writes in colour where it can, for example on GitHub.
      const lines = said.map((each) => plain(stripVTControlCharacters(each.map(String).join(" "))));
      await same(log, `${lines.join("\n")}\n`);
    });
}
