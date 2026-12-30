import { expect, test } from "vitest";
import { Browser, idOf, join, organization, problem, World } from "./support.ts";

async function start(options: Parameters<typeof World.start>[0] = {}) {
  const world = await World.start(options);
  const olive = await world.operator();
  const id = await organization(olive, "Harbour");
  const boards = await world.project();
  const mia = await join(olive, id, { name: "Mia Tan", email: "mia@example.com" });
  return { world, olive, id, boards, mia, at: (page: string) => `/organizations/${id}/${page}` };
}

test("a member sees the people but changes nothing, whatever form they send", async () => {
  const { olive, id, boards, mia, at } = await start();
  const people = await mia.page(at("people"));
  expect(people).toContain("Olive Owner");
  expect(people).not.toContain("Create invitation");
  const person = await idOf(olive, boards);
  for (const [page, form] of [
    ["people", { do: "invite", email: "eve@example.com", role: "admin" }],
    ["people", { do: "role", person: await idOf(mia, boards), role: "admin" }],
    ["people", { do: "remove", person }],
    ["groups", { do: "create", name: "Mine" }],
    ["settings", { do: "rename", name: "Mine" }],
    ["settings", { do: "rules", outside: "on" }],
    ["settings", { do: "limit", limit: "" }],
  ] as const)
    expect((await mia.post(at(page), form)).status, form.do).toBe(403);
  for (const page of ["settings", "activity"]) expect((await mia.send(at(page))).status).toBe(403);
  for (const page of ["organizations", "people", "projects"])
    expect((await mia.send(`/server/${page}`)).status).toBe(403);
  expect(
    (await mia.post("/server/organizations", { do: "credits", organization: id, credits: "9" }))
      .status,
  ).toBe(403);
  expect(await olive.page(at("activity"))).not.toContain("Mine");
});

test("credits come in through the operator, are spent by projects, and stop at each person's limit", async () => {
  const { world, olive, id, boards, mia, at } = await start({ credits: true });
  const person = await idOf(mia, boards);
  const reserve = (reference: string, credits: number) =>
    world.call(boards, "reserve", {
      ...{ organization: id, person, reference, what: "Board", credits, minutes: 10 },
    });
  await expect(reserve("one", 1)).rejects.toThrow("no_credits");
  const add = (reference: string) =>
    olive.submit("/server/organizations", "credits", {
      ...{ organization: id, credits: "1,000", note: "Team plan", reference },
    });
  await add("december");
  // Sent twice by a slow connection.
  await expect(add("december")).rejects.toThrow("added already");
  expect(await olive.page(`/organizations/${id}`)).toContain("<dd>1,000</dd>");

  const { id: usage } = await reserve("one", 100);
  await world.call(boards, "settle", { id: usage, credits: 40.5 });
  await olive.submit(at("settings"), "limit", { limit: "50" });
  await expect(reserve("two", 10)).rejects.toThrow("over_limit");
  expect(await reserve("three", 9.5)).toBeTruthy();

  const spent = await mia.page(at("usage"));
  expect(spent).toContain(">40.5<");
  // Mia sees her own usage, and Gus sees nothing of it.
  const gus = await join(olive, id, { name: "Gus", email: "gus@example.com" });
  expect(await gus.page(at("usage"))).not.toContain(">40.5<");
  expect(await olive.page(at("usage"))).toContain("Mia Tan");
  expect(await olive.page(at("activity"))).toContain("Added 1,000 credits: Team plan");
});

test.each(["-5", "1e400", "abc", "99999999999999"])(
  "%s is no amount of credits",
  async (credits) => {
    const { olive, id } = await start({ credits: true });
    const answer = await olive.post("/server/organizations", {
      ...{ do: "credits", organization: id, credits, note: "", reference: "r" },
    });
    expect(answer.status).toBe(400);
    expect(problem(await answer.text())).toBeTruthy();
  },
);

test("turning off sharing with outsiders closes what they had, and turning it on opens it again", async () => {
  const { world, olive, id, boards, mia, at } = await start();
  const invite = async () =>
    world.call(boards, "invite", {
      person: await idOf(mia, boards),
      organization: id,
      ...{ email: "leo@client.example", about: "Launch plan", returnTo: `${boards.origin}/b/1` },
    });
  const { url, listed } = await invite();
  const leo = new Browser(world);
  await leo.post(url ?? "", { name: "Leo", password: "a long password" });
  const principals = async () => world.principals(boards, await idOf(leo, boards));
  expect(await principals()).toContain(listed.principal);
  await olive.submit(at("settings"), "rules", { public: "on" });
  expect(await principals()).not.toContain(listed.principal);
  await expect(invite()).rejects.toThrow("forbidden");
  expect(await world.call(boards, "rules", { organization: id })).toEqual({
    shareOutside: false,
    sharePublicly: true,
  });
  await olive.submit(at("settings"), "rules", { public: "on", outside: "on" });
  expect(await principals()).toContain(listed.principal);
});

test("what people type is shown as text", async () => {
  const { olive, id, at } = await start();
  const name = `<img src=x onerror=alert(1)>"'`;
  await olive.submit(at("settings"), "rename", { name });
  await olive.submit(at("groups"), "create", { name });
  await join(olive, id, { name, email: "x@example.com" });
  for (const page of ["people", "groups", "settings", "activity"])
    expect(await olive.page(at(page)), page).not.toContain("<img");
  const page = await olive.send(at("people?done=<img src=x>"));
  expect(await page.text()).not.toContain("<img");
  const policy = page.headers.get("content-security-policy");
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(page.headers.get("cache-control")).toBe("no-store");
});

test("changing a password signs every device out, here and in projects", async () => {
  const { world, mia, boards } = await start();
  const person = await idOf(mia, boards);
  const signIn = async (password: string) => {
    const browser = new Browser(world);
    const answer = await browser.post("/signin", { email: "mia@example.com", password });
    return answer.status === 303 ? browser : null;
  };
  const phone = await signIn("a long password");
  const change = (current: string) =>
    mia.post("/account", { do: "password", current, password: "a newer password" });
  expect((await change("wrong password")).status).toBe(403);
  expect((await phone?.send("/"))?.status).toBe(200);
  expect((await change("a long password")).status).toBe(303);
  for (const device of [mia, phone]) expect((await device?.send("/"))?.status).toBe(303);
  expect(await signIn("a long password")).toBeNull();
  expect(await signIn("a newer password")).not.toBeNull();
  expect((await world.call(boards, "identity", { person })).signedOutAt).not.toBeNull();
});

test("removing a person from the server removes all of them", async () => {
  const { world, olive, id, boards, mia, at } = await start();
  const person = await idOf(mia, boards);
  await olive.submit("/server/people", "remove", { person });
  await expect(world.call(boards, "identity", { person })).rejects.toThrow("not_found");
  expect((await mia.send("/")).status).toBe(303);
  expect(await olive.page(at("people"))).not.toContain("Mia Tan");
  const alone = await olive.post("/server/people", {
    ...{ do: "remove", person: await idOf(olive, boards) },
  });
  expect(alone.status).toBeGreaterThanOrEqual(400);
  // The address is free again, for a new person who gets nothing of the old one.
  const again = await join(olive, id, { name: "Mia Two", email: "mia@example.com" });
  expect(await idOf(again, boards)).not.toBe(person);
});

test("the operator sees what is connected, and is told how to connect more", async () => {
  const { olive, boards } = await start();
  const page = await olive.page("/server/projects");
  expect(page).toContain(boards.resource);
  expect(page).toContain("agent-access connect --server http://localhost:8788");
  const form = {
    ...{ do: "connect", name: "Eve", url: "https://eve.example" },
    callback: "https://eve.example/cb",
  };
  expect((await olive.post("/server/projects", form)).status).toBe(400);
  expect(await olive.page("/server/projects")).not.toContain("eve.example");
});
