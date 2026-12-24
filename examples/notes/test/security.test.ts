/** Ways in that a security review found. Each of these worked once. */
import type { Added, Sharing } from "@agent-access/client";
import { expect, test } from "vitest";
import {
  Browser,
  idOf,
  join,
  location,
  organization,
} from "../../../packages/core/test/support.ts";
import { ORIGIN, start } from "./support.ts";

async function harbour(options: Parameters<typeof start>[0] = {}) {
  const all = await start(options);
  const id = await organization(all.olive, "Harbour");
  const mia = await join(all.olive, id, { name: "Mia", email: "mia@example.com" });
  const owner = all.visitor(all.olive);
  await owner.open("/");
  const note = await owner.note(id);
  const editor = all.visitor(mia);
  await editor.open("/");
  const member = `member:${id}:${await idOf(mia, all.project)}`;
  await owner.share(note, "POST", { principal: member, role: "editor" });
  return { ...all, id, owner, note, editor, member };
}

test("typing the owner's address does not get around who may change the owner", async () => {
  const { owner, editor, note, store } = await harbour();
  const before = store.shares(note);
  const typed = { email: "Olive@example.com", role: "viewer" };
  expect(await editor.share(note, "POST", typed)).toMatchObject({ error: { code: "forbidden" } });
  // Nor does the only owner step down by it.
  expect(await owner.share(note, "POST", typed)).toMatchObject({ error: { code: "conflict" } });
  expect(store.shares(note)).toEqual(before);
});

test("an editor from outside cannot take the organization's own people off", async () => {
  const { world, visitor, owner, note, id, member, store } = await harbour();
  await owner.share(note, "POST", { principal: `organization:${id}`, role: "viewer" });
  const { url } = await owner.share<Added>(note, "POST", {
    ...{ email: "leo@client.example", role: "editor" },
  });
  const leo = new Browser(world);
  await leo.post(url ?? "", { name: "Leo", password: "a long password" });
  const guest = visitor(leo);
  await guest.open("/");
  const before = store.shares(note);
  for (const principal of [member, `organization:${id}`])
    expect(await guest.share(note, "DELETE", { principal })).toMatchObject({
      error: { code: "forbidden" },
    });
  expect(store.shares(note)).toEqual(before);
});

test("someone from elsewhere does not learn whom a public item is shared with", async () => {
  const { olive, visitor, owner, note } = await harbour();
  await owner.share(note, "POST", { principal: "everyone", role: "viewer" });
  await owner.share(note, "POST", { email: "secret@bank.example", role: "viewer" });
  const sam = visitor(
    await join(olive, await organization(olive, "Other"), { name: "Sam", email: "sam@x.example" }),
  );
  await sam.open("/");
  expect(await sam.share<Sharing>(note, "GET")).toMatchObject({
    ...{ name: "Plan", roles: [], shares: [] },
  });
});

test("signing in never ends on another site, however the address is written", async () => {
  const { owner, visitor, olive } = await harbour();
  for (const to of ["/.//evil.example/login", "/..//evil.example", "/x/..//evil.example"]) {
    const start = await owner.send(`/access/signin?return=${encodeURIComponent(to)}`);
    const answer = location(await olive.send(location(start)));
    const last = location(await owner.send(answer));
    expect(new URL(last, ORIGIN).origin, to).toBe(ORIGIN);
  }
  expect((await visitor(olive).open("/?a=b")).url).toBe(`${ORIGIN}/?a=b`);
});

test("a share that is refused sends no email", async () => {
  const { world, owner, note } = await harbour({ mail: true });
  const sent = world.mails.length;
  const answer = await owner.share(note, "POST", { email: "leo@client.example", role: "owner" });
  expect(answer).toMatchObject({ error: { code: "invalid" } });
  expect(world.mails).toHaveLength(sent);
});
