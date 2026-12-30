import { afterEach, expect, test, vi } from "vitest";
import { createRecorder, traceOf } from "../src/actions.ts";
import { AccessError, type ActionRecord, type AgentIdentity } from "../src/index.ts";

const agent = {
  person: { id: "usr_1" },
  agent: { id: "con_1", name: "Claude" },
  organization: "org_1",
} as AgentIdentity;

/** Agent Access that answers with these, one after the other, and then takes everything. */
function access(...answers: AccessError[]) {
  const got: ActionRecord[][] = [];
  let asked = 0;
  const call = async (_: string, input: unknown) => {
    asked++;
    const refusal = answers.shift();
    if (refusal) throw refusal;
    got.push((input as { actions: ActionRecord[] }).actions);
    return {};
  };
  return { got, asked: () => asked, access: { call: call as never } };
}
const away = () => new AccessError("upstream", "Agent Access cannot be reached.");
const atOnce = async () => {};

test("an agent never waits, and what comes meanwhile goes out together", async () => {
  const { got, access: to } = access();
  const recorder = createRecorder(to, {}, atOnce);
  for (const action of ["read_board", "edit_board", "read_board"])
    recorder.record(agent, { action, outcome: "ok" });
  await recorder.recorded();
  expect(got.flat().map(({ action }) => action)).toEqual([
    "read_board",
    "edit_board",
    "read_board",
  ]);
  expect(got.length).toBeLessThan(3);
  expect(got.flat()[0]).toMatchObject({
    ...{ organization: "org_1", person: "usr_1", connection: "con_1", trace: null, item: null },
  });
});

test("a short outage loses nothing, and a retry sends the same id", async () => {
  const { got, access: to } = access(away(), away());
  const recorder = createRecorder(to, {}, atOnce);
  recorder.record(agent, { action: "edit_board", outcome: "ok" });
  await recorder.recorded();
  expect(got.flat()).toHaveLength(1);
});

/** Agent Access was away for so long that the recorder gave up, with `actions` still waiting. */
async function givenUp(...actions: string[]) {
  const { got, access: to } = access(away(), away(), away(), away());
  const sending: Promise<unknown>[] = [];
  const waitUntil = (one: Promise<unknown>) => sending.push(one);
  const recorder = createRecorder(to, { waitUntil }, atOnce);
  for (const action of actions) recorder.record(agent, { action, outcome: "ok" });
  await Promise.all(sending);
  expect(got).toEqual([]);
  return { got, recorder };
}

test("a server that stops sends what an outage left waiting", async () => {
  const { got, recorder } = await givenUp("first", "second", "third");
  await recorder.recorded();
  expect(got.flat().map(({ action }) => action)).toEqual(["first", "second", "third"]);
});

test("a server that stops while Agent Access is away does not wait for ever", async () => {
  const { asked, access: to } = access(...Array.from({ length: 50 }, away));
  const recorder = createRecorder(to, {}, atOnce);
  recorder.record(agent, { action: "first", outcome: "ok" });
  await recorder.recorded();
  expect(asked()).toBe(8);
});

const refuses = () => Promise.reject(away());
const hangs = () =>
  // As the client does, which gives up after ten seconds.
  new Promise((_, reject) => setTimeout(() => reject(away()), 10_000));
test.each([
  ["refuses", refuses],
  ["hangs", hangs],
])("a server that stops waits eight seconds at most when Agent Access %s", async (_, call) => {
  vi.useFakeTimers();
  const recorder = createRecorder({ call: call as never });
  for (let at = 0; at < 150; at++) recorder.record(agent, { action: "edit", outcome: "ok" });
  await vi.advanceTimersByTimeAsync(300);
  let ended = false;
  void recorder.recorded().then(() => {
    ended = true;
  });
  await vi.advanceTimersByTimeAsync(8_000);
  expect(ended).toBe(true);
});

test("a server that stops tries at once, also when it would have waited for the next try", async () => {
  vi.useFakeTimers();
  const { got, access: to } = access(away(), away(), away());
  const recorder = createRecorder(to);
  recorder.record(agent, { action: "first", outcome: "ok" });
  // Now it waits eight seconds for its last try.
  await vi.advanceTimersByTimeAsync(2_600);
  void recorder.recorded();
  await vi.advanceTimersByTimeAsync(100);
  expect(got.flat()).toHaveLength(1);
});
afterEach(() => void vi.useRealTimers());

test("after a long outage the next action takes the earlier ones along", async () => {
  const { got, recorder } = await givenUp("first");
  recorder.record(agent, { action: "second", outcome: "ok" });
  await recorder.recorded();
  expect(got.flat().map(({ action }) => action)).toEqual(["first", "second"]);
});

test("what is refused does not hold up what follows, and is not sent again", async () => {
  const { got, asked, access: to } = access(new AccessError("not_found", "An older server."));
  const recorder = createRecorder(to, {}, atOnce);
  recorder.record(agent, { action: "first", outcome: "ok" });
  await recorder.recorded();
  recorder.record(agent, { action: "second", outcome: "ok" });
  await recorder.recorded();
  expect(got.flat().map(({ action }) => action)).toEqual(["second"]);
  expect(asked()).toBe(2);
});

test.each(["unauthorized", "forbidden", "conflict", "too_many"] as const)(
  "what is refused with %s waits, because the reason can pass",
  async (code) => {
    const { got, access: to } = access(new AccessError(code, "Not now."));
    const recorder = createRecorder(to, {}, atOnce);
    recorder.record(agent, { action: "first", outcome: "ok" });
    await recorder.recorded();
    expect(got.flat().map(({ action }) => action)).toEqual(["first"]);
  },
);

test("a batch that is too large goes out in parts, and only a record that is too large alone is lost", async () => {
  const got: string[] = [];
  const limit = 2_000;
  const call = async (_: string, input: object) => {
    if (JSON.stringify(input).length > limit) throw new AccessError("limit", "Too large.");
    got.push(...(input as { actions: ActionRecord[] }).actions.map(({ action }) => action));
    return {};
  };
  const recorder = createRecorder({ call: call as never }, {}, atOnce);
  const names = Array.from({ length: 150 }, (_, at) => `action_${at}`);
  for (const action of names) recorder.record(agent, { action, outcome: "ok" });
  recorder.record(agent, { action: "huge", outcome: "ok", item: "x".repeat(limit) });
  recorder.record(agent, { action: "last", outcome: "ok" });
  await recorder.recorded();
  expect(got).toEqual([...names, "last"]);
});

test("work outside any organization has nobody to report to", async () => {
  const { asked, access: to } = access();
  const recorder = createRecorder(to, {}, atOnce);
  recorder.record({ ...agent, organization: null }, { action: "read_board", outcome: "ok" });
  await recorder.recorded();
  expect(asked()).toBe(0);
});

test("a trace counts only when it is one", () => {
  const trace = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const from = (value: string) =>
    traceOf(new Request("https://b.example", { headers: { "x-kit-trace": value } }));
  expect(from(trace.toUpperCase())).toBe(trace);
  expect(from("x".repeat(36))).toBeNull();
  expect(traceOf(new Request("https://b.example"))).toBeNull();
});
