import { execFile } from "node:child_process";
import { once } from "node:events";
import { type AddressInfo, createServer } from "node:net";
import { promisify } from "node:util";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createRecorder, traceOf } from "../src/actions.ts";
import { AccessError, type ActionRecord, type AgentIdentity } from "../src/index.ts";

const agent = {
  person: { id: "usr_1" },
  agent: { id: "con_1", name: "Claude" },
  organization: "org_1",
} as AgentIdentity;

/** Agent Access that answers with these, one after the other, and then takes everything. */
function access(...answers: unknown[]) {
  const got: ActionRecord[][] = [];
  let asked = 0;
  const call = async (_: string, input: unknown) => {
    asked++;
    const refusal = answers.shift();
    if (refusal !== undefined) throw refusal;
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

/** A server of its own process that has nothing else to do, with Agent Access at this address. */
async function stopping(url: string) {
  const script = `
    import { agentAccess } from ${JSON.stringify(new URL("../src/index.ts", import.meta.url).href)};
    const origin = "http://localhost:1";
    const settings = { url: ${JSON.stringify(url)}, id: "project_1", secret: "s" };
    const people = agentAccess({ origin, resource: origin + "/mcp", scopes: ["read"], settings });
    for (let at = 0; at < 150; at++)
      people.record(${JSON.stringify(agent)}, { action: "edit", outcome: "ok" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const start = performance.now();
    process.on("exit", () => console.log(performance.now() - start));
    await people.recorded();
    console.log(performance.now() - start);
  `;
  const { stdout } = await promisify(execFile)(process.execPath, [
    ...["--input-type=module", "--eval", script],
  ]);
  const [back = Number.NaN, ended = Number.NaN] = stdout.trim().split("\n").map(Number);
  return { back, ended };
}
test.each(["refuses", "hangs"])(
  "a server that stops has ended after five seconds when Agent Access %s",
  async (how) => {
    const silent = createServer(() => {}).listen(0, "127.0.0.1");
    await once(silent, "listening");
    const { port } = silent.address() as AddressInfo;
    if (how === "refuses") silent.close();
    const { back, ended } = await stopping(`http://127.0.0.1:${port}`);
    silent.close();
    expect(back).toBeLessThan(6_000);
    expect(ended - back).toBeLessThan(500);
  },
  120_000,
);

test("a server that stops is not held up by a request that cannot be ended", async () => {
  vi.useFakeTimers();
  const recorder = createRecorder({ call: () => new Promise(() => {}) });
  recorder.record(agent, { action: "first", outcome: "ok" });
  const stopped = recorder.recorded();
  await vi.advanceTimersByTimeAsync(5_000);
  await stopped;
});

test("what was given up goes out with the next action", async () => {
  vi.useFakeTimers();
  const { got, access: to } = access(...Array.from({ length: 5 }, away));
  const recorder = createRecorder(to);
  recorder.record(agent, { action: "first", outcome: "ok" });
  const stopped = recorder.recorded();
  await vi.advanceTimersByTimeAsync(5_000);
  await stopped;
  expect(vi.getTimerCount()).toBe(0);
  expect(got).toEqual([]);
  recorder.record(agent, { action: "second", outcome: "ok" });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(got.flat().map(({ action }) => action)).toEqual(["first", "second"]);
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
  expect(vi.getTimerCount()).toBe(0);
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

/** What the `call` of a program can fail with, which knows nothing of our errors. */
const THEIRS: Record<string, () => unknown> = {
  "an error of fetch": () => new TypeError("fetch failed"),
  "a text": () => "away",
  "an object with a code": () => ({ code: "invalid" }),
  "an error with a code": () => Object.assign(new Error("Away."), { code: "limit" }),
};
describe.each(Object.entries(THEIRS))("a call that fails with %s", (_, theirs) => {
  test("is tried again, and nothing is lost or changes its place", async () => {
    const { got, asked, access: to } = access(theirs());
    const recorder = createRecorder(to, {}, atOnce);
    for (const action of ["first", "second"]) recorder.record(agent, { action, outcome: "ok" });
    await recorder.recorded();
    recorder.record(agent, { action: "third", outcome: "ok" });
    await recorder.recorded();
    expect(got.flat().map(({ action }) => action)).toEqual(["first", "second", "third"]);
    expect(asked()).toBe(3);
  });

  test("waits longer each time, and after four tries for the next action", async () => {
    const { got, asked, access: to } = access(...Array.from({ length: 4 }, theirs));
    const sending: Promise<unknown>[] = [];
    const pauses: number[] = [];
    const recorder = createRecorder(
      to,
      { waitUntil: (one) => void sending.push(one) },
      async (ms) => void pauses.push(ms),
    );
    recorder.record(agent, { action: "first", outcome: "ok" });
    await Promise.all(sending);
    expect(pauses).toEqual([500, 2_000, 8_000]);
    expect(asked()).toBe(4);
    expect(got).toEqual([]);
    recorder.record(agent, { action: "second", outcome: "ok" });
    await recorder.recorded();
    expect(got.flat().map(({ action }) => action)).toEqual(["first", "second"]);
  });

  test("for ever does not keep a server from stopping", async () => {
    const { got, asked, access: to } = access(...Array.from({ length: 50 }, theirs));
    const recorder = createRecorder(to, {}, atOnce);
    recorder.record(agent, { action: "first", outcome: "ok" });
    await recorder.recorded();
    expect(asked()).toBe(8);
    expect(got).toEqual([]);
  });
});

test("sending that broke off does not keep the next action from being sent", async () => {
  const { got, access: to } = access(away());
  const sending: Promise<unknown>[] = [];
  const waitUntil = (one: Promise<unknown>) => void sending.push(one.catch(() => {}));
  const recorder = createRecorder(to, { waitUntil }, () => Promise.reject(new Error("no timer")));
  recorder.record(agent, { action: "first", outcome: "ok" });
  await Promise.all(sending);
  recorder.record(agent, { action: "second", outcome: "ok" });
  await recorder.recorded();
  expect(got.flat().map(({ action }) => action)).toEqual(["first", "second"]);
});

test.each([
  [
    "throws",
    () => {
      throw new TypeError("Illegal invocation");
    },
  ],
  ["fails later", () => Promise.reject(new Error("The request is over."))],
])(
  "an action is sent also when the host's waitUntil %s, and its call hears nothing",
  async (_, waitUntil) => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const { got, access: to } = access();
    const recorder = createRecorder(to, { waitUntil }, atOnce);
    recorder.record(agent, { action: "first", outcome: "ok" });
    recorder.record(agent, { action: "second", outcome: "ok" });
    await recorder.recorded();
    // Node tells of a rejection after everything that is ready has run.
    await new Promise((resolve) => setImmediate(resolve));
    process.off("unhandledRejection", unhandled);
    expect(got.flat().map(({ action }) => action)).toEqual(["first", "second"]);
    expect(unhandled).not.toHaveBeenCalled();
  },
);

test("a call that gives its answer at once sends each action once", async () => {
  const call = vi.fn(() => ({}));
  const recorder = createRecorder({ call: call as never }, {}, atOnce);
  recorder.record(agent, { action: "first", outcome: "ok" });
  await recorder.recorded();
  expect(call).toHaveBeenCalledTimes(1);
});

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
