/** The share dialog in a real browser, with both servers on real ports. */

import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { agentAccess, answerSharing, type Share } from "@agent-access/client";
import { createHttpServer } from "@agent-access/node/http";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { idOf, join, organization, World } from "../../../packages/core/test/support.ts";
import { createNotes } from "../src/app.tsx";
import { bundleShareElement } from "../src/share-script.ts";
import { openStore } from "../src/store.ts";

// CHROMIUM, the browser that Playwright downloads, or the Chrome that is installed. Never the real keychain.
const args = ["--use-mock-keychain"];
const { CHROMIUM, CI } = process.env;
const browser: Browser | null = await chromium
  .launch({ args, ...(CHROMIUM && { executablePath: CHROMIUM }) })
  .catch(() => chromium.launch({ args, channel: "chrome" }))
  .catch(() => null);
if (!browser && CI) throw new Error("CI has no browser for the share dialog.");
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
  let oliveId = "";
  /** What a project shares that warns before it does, and is never public. */
  const brain: Share[] = [];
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
    const project = await world.project("Notes", ["read"], origin);
    const people = agentAccess({
      ...{ origin, resource: `${origin}/mcp`, scopes: ["read"] },
      settings: { url: world.config.appOrigin, id: project.id, secret: project.secret },
    });
    listen((request) => world.fetch(request.url, request), accessPort);
    const shareScript = await bundleShareElement();
    const notes = createNotes({ people, store, origin, shareScript });
    listen(async (request) => {
      if (!request.url.includes("/brain/sharing")) return notes(request);
      const by = await people.identity(oliveId);
      if (!by) throw new Error("nobody");
      return answerSharing(people, request, by, {
        ...{ name: "Library", url: `${origin}/brain`, organization: organizationId },
        ...{ roles: ["viewer", "owner"], warning: "They can read all 3,587 documents in it." },
        publicly: false,
        list: async () => brain,
        put: async (share) => void brain.push(share),
        remove: async () => {},
      });
    }, notesPort);

    const context = await browser?.newContext({ viewport: { width: 1000, height: 760 } });
    if (!context) return;
    await context.addCookies(
      [...olive.cookies].map(([name, value]) => ({ name, value, url: world.config.appOrigin })),
    );
    oliveId = await idOf(olive, project);
    brain.push({ principal: `member:${organizationId}:${oliveId}`, role: "owner" });
    const { id } = store.create(
      { organization: organizationId, title: "Launch plan", body: "Ship it." },
      `member:${organizationId}:${oliveId}`,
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

  test("says what somebody new will see, and shares only after a yes", async () => {
    await page.evaluate(() =>
      document.querySelector("agent-share")?.setAttribute("src", "/brain/sharing"),
    );
    await page.getByRole("button", { name: "Share" }).click();
    await page.getByRole("heading", { name: "Share “Library”" }).waitFor();
    expect(await line("Everyone on the internet").count()).toBe(0);

    const everyone = page.getByLabel("What Everyone in Harbour Studio can do");
    await everyone.selectOption("viewer");
    await page.getByText("They can read all 3,587 documents in it.").waitFor();
    await shoot("dialog-warning");
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(await everyone.inputValue()).toBe("");
    expect(brain).toHaveLength(1);

    await page.getByLabel("Add people").fill("mia@harbour.example");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Share with mia@harbour.example?" }).waitFor();
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(await page.getByLabel("Add people").inputValue()).toBe("mia@harbour.example");
    await page.getByRole("button", { name: "Add" }).click();
    await page.locator("dialog").getByRole("button", { name: "Share" }).click();
    await line("Mia Tan").waitFor();
    expect(brain).toHaveLength(2);

    // Not only left out of the dialog.
    const answer = await page.evaluate(async () => {
      const response = await fetch("/brain/sharing", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ principal: "everyone", role: "viewer" }),
      });
      return response.status;
    });
    expect(answer).toBe(403);
    expect(brain).toHaveLength(2);
    await page.reload();
  });

  test("takes the colours of a page that has the same names for its own", async () => {
    await page.addStyleTag({
      content:
        "body { --accent: rgb(1, 2, 3); } agent-share { --agent-share-accent: var(--accent); }",
    });
    await page.evaluate(() => document.querySelector("agent-share")?.open());
    const colour = await page
      .getByRole("button", { name: "Add" })
      .evaluate((button) => getComputedStyle(button).backgroundColor);
    expect(colour).toBe("rgb(1, 2, 3)");
    await page.keyboard.press("Escape");
    await page.reload();
  });

  test("speaks the language of the page, and English where it does not know it", async () => {
    const speak = (lang: string) =>
      page.evaluate((lang) => {
        document.documentElement.lang = lang;
        return document.querySelector("agent-share")?.open();
      }, lang);
    await speak("de-CH");
    await page.getByRole("heading", { name: "„Launch plan“ teilen" }).waitFor();
    await page.getByLabel("Was Olive Owner tun kann").waitFor();
    await speak("xx");
    await page.getByRole("heading", { name: "Share “Launch plan”" }).waitFor();
    await page.keyboard.press("Escape");
  });

  test("fits a phone, in the dark", async () => {
    await page.setViewportSize({ width: 375, height: 700 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.getByRole("button", { name: "Share" }).click();
    await line("<b>Raj</b>").waitFor();
    await shoot("dialog-phone");
    const inside = await page.locator("dialog").evaluate((el) => el.scrollWidth <= el.clientWidth);
    expect(inside).toBe(true);
    expect(problems.filter((text) => !/40[39]/.test(text))).toEqual([]);
  });
});
