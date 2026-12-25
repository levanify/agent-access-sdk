/** What another repository installs: packed, and used from a folder that knows nothing of this one. */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";

const HERE = fileURLToPath(new URL("..", import.meta.url));
const TSC = fileURLToPath(new URL("../../../node_modules/.bin/tsc", import.meta.url));
let product: string;
const run = (command: string, ...args: string[]) =>
  execFileSync(command, args, { cwd: product, encoding: "utf8" });

beforeAll(async () => {
  product = await mkdtemp(join(tmpdir(), "agent-access-product-"));
  execFileSync("pnpm", ["pack", "--pack-destination", product], { cwd: HERE });
  const [file = ""] = (await readdir(product)).filter((name) => name.endsWith(".tgz"));
  const installed = join(product, "node_modules/@agent-access/client");
  await mkdir(installed, { recursive: true });
  run("tar", "-xzf", file, "-C", installed, "--strip-components", "1");
  await writeFile(join(product, "package.json"), '{ "type": "module" }');
}, 60_000);
afterAll(() => rm(product, { recursive: true, force: true }));

test("runs as plain JavaScript, and brings nothing that a product does not need", async () => {
  const script =
    'import { roleFrom } from "@agent-access/client";' +
    'console.log(roleFrom([{ principal: "everyone", role: "viewer" }], null, { sharePublicly: true }))';
  expect(run("node", "--input-type=module", "--eval", script).trim()).toBe("viewer");
  const files = await readdir(join(product, "node_modules/@agent-access/client"));
  expect(files.sort()).toEqual(["LICENSE", "dist", "package.json"]);
});

test("has types that a strict project accepts", async () => {
  await writeFile(
    join(product, "main.ts"),
    `import { type People, readPeople, type Role } from "@agent-access/client";
     import "@agent-access/client/share-element";
     import { pretendPeople } from "@agent-access/client/testing";
     const project = { origin: "https://b.example", resource: "https://b.example/mcp", scopes: [] };
     export const people: People = readPeople({}, { ...project, project: "boards" });
     pretendPeople(project).person("Mia");
     export const role: Promise<Role | null> = people.roleOf({ organization: null, shares: [] }, null);
     // @ts-expect-error The shares are missing, so the types are really there.
     people.roleOf({ organization: null }, null);`,
  );
  const lib = ["--lib", "ES2023,DOM,DOM.Iterable", "--target", "ES2023"];
  run(TSC, "--noEmit", "--strict", "--module", "nodenext", ...lib, "main.ts");
}, 60_000);
