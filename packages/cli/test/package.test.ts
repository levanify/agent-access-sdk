/** What other repositories install: both archives, in a folder that knows nothing of this one. */
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const NAMES = ["client", "cli"] as const;
let product: string;
const run = (command: string, ...args: string[]) =>
  execFileSync(command, args, { cwd: product, encoding: "utf8", stdio: "pipe" });

beforeAll(async () => {
  product = await mkdtemp(join(tmpdir(), "agent-access-product-"));
  // One after the other: the second builds the first again.
  for (const name of NAMES)
    execFileSync("pnpm", ["pack", "--pack-destination", product], {
      cwd: join(ROOT, "packages", name),
    });
  const files = await readdir(product);
  const archives = NAMES.map((name): [string, string] => [
    `@agent-access/${name}`,
    `file:./${files.find((file) => file.startsWith(`agent-access-${name}-`))}`,
  ]);
  const [client = []] = archives;
  // The client leaves it to the product which copy there is.
  const { peerDependencies } = JSON.parse(
    await readFile(join(ROOT, "packages/client/package.json"), "utf8"),
  ) as { peerDependencies: Record<string, string> };
  await writeFile(
    join(product, "package.json"),
    JSON.stringify({
      ...{ name: "product", type: "module" },
      dependencies: { ...Object.fromEntries(archives), ...peerDependencies },
      // Neither is on npm, so what the CLI needs of the client comes from the file as well.
      pnpm: { overrides: Object.fromEntries([client]) },
    }),
  );
  run("pnpm", "install", "--prefer-offline", "--ignore-workspace");
}, 120_000);
afterAll(() => rm(product, { recursive: true, force: true }));

const installed = (name: string) => join(product, "node_modules/@agent-access", name);
const manifestOf = async (name: string) =>
  JSON.parse(await readFile(join(installed(name), "package.json"), "utf8")) as {
    exports: Record<string, unknown>;
    dependencies?: Record<string, string>;
  };

/** Every entry of `exports`, as somebody writes it, with the names that it gives. */
async function entries(): Promise<Record<string, string[]>> {
  const all = await Promise.all(
    NAMES.map(async (name) => {
      const { exports } = await manifestOf(name);
      return Object.keys(exports).map((path) => `@agent-access/${name}${path.slice(1)}`);
    }),
  );
  const script = `
    // The share dialog is for a browser.
    globalThis.HTMLElement = class {};
    globalThis.customElements = { get() {}, define() {} };
    const found = {};
    for (const entry of ${JSON.stringify(all.flat())}) found[entry] = Object.keys(await import(entry));
    console.log(JSON.stringify(found));`;
  return JSON.parse(run("node", "--input-type=module", "--eval", script)) as Record<
    string,
    string[]
  >;
}

test("every entry of the packages can be imported, and nothing else is in them", async () => {
  expect(await entries()).toEqual({
    "@agent-access/client": expect.arrayContaining(["readPeople", "roleFrom", "AccessError"]),
    "@agent-access/client/share-element": ["AgentShare"],
    "@agent-access/client/testing": ["pretendPeople"],
    "@agent-access/client/effect": expect.arrayContaining(["Caller", "enterAgent", "layer"]),
    "@agent-access/client/effect/testing": ["pretendPeople"],
    "@agent-access/cli": expect.arrayContaining([
      ...["connectOperator", "ensurePermits", "ensureProject", "PRODUCTS"],
    ]),
  });
  for (const name of NAMES)
    expect(
      (await readdir(installed(name))).filter((file) => file !== "node_modules").sort(),
    ).toEqual(["LICENSE", "dist", "package.json"]);
  expect((await manifestOf("client")).dependencies).toBeUndefined();
  // A page gets the share dialog alone, without Effect.
  for (const file of ["share-element.js", "share-words.js"])
    expect(await readFile(join(installed("client"), "dist", file), "utf8")).not.toMatch(
      /from "(?!\.\/share-words)/,
    );
  expect(run("pnpm", "exec", "agent-access", "--help")).toContain("agent-access connect");
});

test("has types that a strict project accepts", async () => {
  await writeFile(
    join(product, "main.ts"),
    `import { type People, readPeople, type Role } from "@agent-access/client";
     import "@agent-access/client/share-element";
     import { pretendPeople } from "@agent-access/client/testing";
     import { Caller, enterAgent, People as Service } from "@agent-access/client/effect";
     import { pretendPeople as pretend } from "@agent-access/client/effect/testing";
     import { Effect } from "effect";
     import { connectOperator, ensureProject, type Ensured, PRODUCTS } from "@agent-access/cli";
     const project = { origin: "https://b.example", resource: "https://b.example/mcp", scopes: [] };
     export const people: People = readPeople({}, { ...project, project: "boards" });
     pretendPeople(project).person("Mia");
     export const role: Promise<Role | null> = people.roleOf({ organization: null, shares: [] }, null);
     // @ts-expect-error The shares are missing, so the types are really there.
     people.roleOf({ organization: null }, null);
     export const caller: Effect.Effect<string, unknown> = enterAgent(new Request(project.origin)).pipe(
       Effect.flatMap(({ services }) => Effect.provideContext(Caller, services)),
       Effect.map(({ person }) => person.id),
       Effect.provide(pretend(project).layer),
     );
     // @ts-expect-error Nobody said who the people are.
     export const nobody: Effect.Effect<unknown> = Service;
     const { name, url } = PRODUCTS.tables;
     const operator = connectOperator({ url, ownerKey: "" });
     export const ensured: Promise<Ensured> = ensureProject(operator, {
       name, url, callback: url, resource: null, scopes: [],
     });
     // @ts-expect-error The same for the CLI.
     ensureProject(operator, { name });`,
  );
  const lib = ["--lib", "ES2023,DOM,DOM.Iterable", "--target", "ES2023"];
  const tsc = join(ROOT, "node_modules/.bin/tsc");
  run(tsc, "--noEmit", "--strict", "--module", "nodenext", ...lib, "main.ts");
}, 60_000);
