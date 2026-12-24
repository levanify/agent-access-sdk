/** The share dialog in a real browser, with both servers on real ports. */

import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { connectAccess } from "@agent-access/client";
import { createHttpServer } from "@agent-access/node/http";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { idOf, join, organization, World } from "../../../packages/core/test/support.ts";
import { createNotes } from "../src/app.tsx";
import { bundleShareElement } from "../src/share-script.ts";
import { openStore } from "../src/store.ts";

// The browser that Playwright downloads, or the Chrome that is installed. Never the real keychain.
const args = ["--use-mock-keychain"];
const browser: Browser | null = await chromium
  .launch({ args })
  .catch(() => chromium.launch({ args, channel: "chrome" }))
  .catch(() => null);
if (!browser)
  process.stderr.write("Share dialog not tested: run `pnpm exec playwright install chromium`.\n");
afterAll(() => browser?.close());
const shots = process.env.SCREENSHOTS;
if (shots) mkdirSync(shots, { recursive: true });

async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

describe.runIf(browser)("the share dialog", () => {
  const servers: ReturnType<typeof createHttpServer>[] = [];
  let page: Page;
  let organizationId = "";
  let noteId = "";
  let origin = "";
  const problems: string[] = [];
  const listen = (handler: (request: Request) => Promise<Response>, port: number) =>
    servers.push(createHttpServer(handler, { scheme: "http:", trustProxy: false }).listen(port));
  const store = openStore(":memory:");

  beforeAll(async () => {
    const [accessPort, notesPort] = [await freePort(), await freePort()];
    const world = await World.start({ appOrigin: `http://localhost:${accessPort}` });
    const olive = await world.operator();
    organizationId = await organization(olive, "Harbour Studio");
    await join(olive, organizationId, { name: "Mia Tan", email: "mia@harbour.example" });
    await join(olive, organizationId, { name: "<b>Raj</b>", email: "raj@harbour.example" });
    await olive.submit(`/organizations/${organizationId}/groups`, "create", { name: "Design" });
    origin = `http://localhost:${notesPort}`;
    const project = await world.project(olive, "Notes", ["read"], origin);
    const access = connectAccess({ url: world.config.appOrigin, ...project });
    listen((request) => world.fetch(request.url, request), accessPort);
    const shareScript = await bundleShareElement();
    listen(createNotes({ access, store, origin, shareScript }), notesPort);

    const context = await browser?.newContext({ viewport: { width: 1000, height: 760 } });
    if (!context) return;
    await context.addCookies(
      [...olive.cookies].map(([name, value]) => ({ name, value, url: world.config.appOrigin })),
    );
    const { id } = store.create(
      { organization: organizationId, title: "Launch plan", body: "Ship it." },
      `member:${organizationId}:${await idOf(olive, project)}`,
    );
    noteId = id;
    page = await context.newPage();
    page.setDefaultTimeout(5_000);
    page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
    page.on("pageerror", (error) => problems.push(error.message));
    await page.goto(`${origin}/notes/${id}`);
  }, 60_000);
  afterAll(() => {
    for (const server of servers) {
      server.close();
      server.closeAllConnections();
    }
  });
  const shoot = async (name: string) => {
    if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
  };
  const line = (name: string) => page.locator("dialog li", { hasText: name });

  test("finds a colleague with the keyboard alone, and gives them access", async () => {
    await page.getByRole("button", { name: "Share" }).click();
    await page.getByRole("heading", { name: "Share “Launch plan”" }).waitFor();
    await page.getByLabel("Add people").fill("mia");
    await page.getByRole("option", { name: "Mia Tan" }).waitFor();
    await shoot("dialog-found");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await line("Mia Tan").waitFor();
    expect(await page.getByLabel("What Mia Tan can do").inputValue()).toBe("viewer");
    await page.getByLabel("What Mia Tan can do").selectOption("editor");
    await expect
      .poll(() => store.shares(noteId))
      .toMatchObject([{ role: "owner" }, { role: "editor" }]);
  });

  test("shows a name as text, and invites an address that is not known with a link to pass on", async () => {
    await page.getByLabel("Add people").fill("raj");
    await page.getByRole("option", { name: "<b>Raj</b>" }).click();
    await line("<b>Raj</b>").waitFor();
    await page.getByLabel("Add people").fill("leo@client.example");
    await page.keyboard.press("Enter");
    const link = page.getByLabel("Link for them");
    expect(await link.inputValue()).toMatch(/^http:\/\/localhost:\d+\/invitations\/\w+$/);
    await line("leo@client.example").waitFor();
    await shoot("dialog-invited");
  });

  test("opens to everybody, explains a refusal, and takes access away", async () => {
    await page.getByLabel("What Everyone in Harbour Studio can do").selectOption("viewer");
    await page.getByLabel("What Everyone on the internet can do").selectOption("viewer");
    await expect
      .poll(() => page.getByLabel("What Everyone on the internet can do").inputValue())
      .toBe("viewer");
    const visitor = await browser?.newPage();
    await visitor?.goto(page.url());
    expect(await visitor?.getByLabel("Text").inputValue()).toBe("Ship it.");
    await visitor?.close();

    await page.getByLabel("What Olive Owner can do").selectOption("viewer");
    await page.getByRole("alert").waitFor();
    expect(await page.getByRole("alert").textContent()).toContain("Somebody has to own it");
    expect(await page.getByLabel("What Olive Owner can do").inputValue()).toBe("owner");
    await shoot("dialog-refused");

    await page.getByLabel("What Mia Tan can do").selectOption({ label: "Remove" });
    await expect.poll(() => line("Mia Tan").count()).toBe(0);
    await page.keyboard.press("Escape");
    expect(await page.locator("dialog").isVisible()).toBe(false);
  });

  test("fits a phone, in the dark", async () => {
    await page.setViewportSize({ width: 375, height: 700 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.getByRole("button", { name: "Share" }).click();
    await line("<b>Raj</b>").waitFor();
    await shoot("dialog-phone");
    const inside = await page.locator("dialog").evaluate((el) => el.scrollWidth <= el.clientWidth);
    expect(inside).toBe(true);
    expect(problems.filter((text) => !text.includes("409"))).toEqual([]);
  });
});
