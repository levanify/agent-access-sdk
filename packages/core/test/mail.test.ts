import { expect, test, vi } from "vitest";
import { Browser, idOf, join, location, organization, shown, World } from "./support.ts";

const LINK = /https?:\/\/\S+/;
async function start() {
  const world = await World.start({ mail: true });
  const olive = await world.operator();
  const id = await organization(olive, "Harbour Studio");
  const people = `/organizations/${id}/people`;
  const invite = (email: string) => olive.submit(people, "invite", { email, role: "member" });
  return { world, olive, id, invite };
}

test("an invitation is emailed, and its link is still shown", async () => {
  const { world, invite } = await start();
  const page = await invite("mia@example.com");
  expect(page).toContain("We sent this to");
  const [mail] = world.mails;
  expect(mail).toMatchObject({
    to: "mia@example.com",
    subject: "Olive Owner invited you to Harbour Studio",
  });
  expect(LINK.exec(mail?.text ?? "")?.[0]).toBe(shown(page));
});

test("whoever shares an item hears whether an email went out, and names cannot carry links", async () => {
  const { world, olive, id } = await start();
  const boards = await world.project(olive);
  const share = (about: string, email = "leo@client.example") =>
    world.call(boards, "invite", {
      ...{ person: olive.id, organization: id, email, about },
      returnTo: `${boards.origin}/b/1`,
    });
  await idOf(olive, boards);
  expect(await share("Launch plan")).toMatchObject({ emailed: true });
  expect(world.mails[0]?.subject).toBe("Olive Owner shared Launch plan with you");
  await share("Your prize: win.example/claim");
  expect(world.mails[1]?.subject).toBe("Olive Owner shared something with you");
  expect(world.mails[1]?.text).not.toContain("win.example");

  // A mail server that is down does not stop the invitation.
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  world.ports.mail = () => Promise.reject(Object.assign(new Error("no leo@"), { code: "ESOCKET" }));
  const answer = await share("Launch plan");
  expect(answer).toMatchObject({ emailed: false });
  expect(answer.url).toMatch(LINK);
  expect(quiet.mock.calls.join()).toContain("ESOCKET");
  expect(quiet.mock.calls.join()).not.toContain("leo@");
  quiet.mockRestore();
});

test("a mail server that never answers does not keep the link from whoever shares", async () => {
  const { world, olive, id } = await start();
  const boards = await world.project(olive);
  await idOf(olive, boards);
  world.ports.mail = () => new Promise(() => {});
  const began = Date.now();
  const answer = await world.call(boards, "invite", {
    ...{ person: olive.id, organization: id, email: "leo@client.example", about: "Plan" },
    returnTo: `${boards.origin}/b/1`,
  });
  // Projects wait ten seconds for any answer.
  expect(Date.now() - began).toBeLessThan(7_000);
  expect(answer).toMatchObject({ emailed: false });
  expect(answer.url).toMatch(LINK);
}, 12_000);

test.each([
  "i❤.ws/claim",
  "cafe\u0301.com/claim",
  "कंपनी.भारत/claim",
  "win。example",
  "win．example",
])("%s is not repeated in an email", async (name) => {
  const { world, olive } = await start();
  const other = await organization(olive, name);
  await olive.submit(`/organizations/${other}/people`, "invite", {
    ...{ email: "leo@client.example", role: "member" },
  });
  expect(world.mails[0]?.subject).toBe("Olive Owner invited you to their organization");
});

test("an ordinary name with dots stays as it is", async () => {
  const { world, olive } = await start();
  const other = await organization(olive, "J.R. Smith & Co. 2.0");
  await olive.submit(`/organizations/${other}/people`, "invite", {
    ...{ email: "leo@client.example", role: "member" },
  });
  expect(world.mails[0]?.subject).toBe("Olive Owner invited you to J.R. Smith & Co. 2.0");
});

test("nobody gets email after email, and one person cannot make the server send email without end", async () => {
  const { world, invite } = await start();
  for (let i = 0; i < 52; i++) await invite(`person${i}@example.com`);
  expect(world.mails).toHaveLength(50);
  world.mails.length = 0;
  world.ports.clock = new Date(world.ports.clock.getTime() + 25 * 60 * 60_000);
  for (let i = 0; i < 7; i++) await invite("mia@example.com");
  expect(world.mails).toHaveLength(5);
});

test("a forgotten password is replaced by email, and nobody learns who has an account", async () => {
  const { world, olive, id } = await start();
  const mia = await join(olive, id, { name: "Mia", email: "mia@example.com" });
  world.mails.length = 0;
  const ask = async (email: string) => {
    const response = await new Browser(world).post("/signin/forgot", { email });
    const text = (await response.text()).replaceAll(/nonce(="|-)[^"']+/g, "");
    await Promise.all(world.deferred);
    return { status: response.status, text };
  };
  expect(await new Browser(world).page("/signin")).toContain("/signin/forgot");
  const known = await ask("Mia@example.com");
  expect(known.status).toBe(200);
  expect(await ask("nobody@example.com")).toEqual(known);
  // A mailbox is no second way to run the server.
  expect(await ask("olive@example.com")).toEqual(known);
  expect(world.mails.map(({ to }) => to)).toEqual(["mia@example.com"]);

  // Asking again, as anybody can, does not end the link that is on its way.
  await ask("mia@example.com");
  const path = new URL(LINK.exec(world.mails[0]?.text ?? "")?.[0] ?? "").pathname;
  const back = new Browser(world);
  const chosen = await back.post(path, { password: "another password" });
  expect(location(chosen)).toBe(`${world.config.appOrigin}/`);
  expect(await back.page("/")).toContain("Hello, Mia");
  expect((await mia.send("/")).status).toBe(303);
  const second = new URL(LINK.exec(world.mails[1]?.text ?? "")?.[0] ?? "").pathname;
  expect((await back.send(second)).status).toBe(404);

  for (let i = 0; i < 6; i++) await ask("mia@example.com");
  expect(world.mails.length).toBeLessThanOrEqual(5);
});

test("a link to choose a password ends after an hour", async () => {
  const { world, olive, id } = await start();
  await join(olive, id, { name: "Mia", email: "mia@example.com" });
  await new Browser(world).post("/signin/forgot", { email: "mia@example.com" });
  await Promise.all(world.deferred);
  const path = new URL(LINK.exec(world.mails.at(-1)?.text ?? "")?.[0] ?? "").pathname;
  expect((await world.fetch(path)).status).toBe(200);
  world.ports.clock = new Date(world.ports.clock.getTime() + 61 * 60_000);
  expect((await world.fetch(path)).status).toBe(404);
});

test("without a mail server nothing promises an email", async () => {
  const world = await World.start();
  await world.operator();
  expect(await new Browser(world).page("/signin")).not.toContain("/signin/forgot");
  expect((await new Browser(world).send("/signin/forgot")).status).toBe(404);
});
