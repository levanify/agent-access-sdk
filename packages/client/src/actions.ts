/** Tells Agent Access what agents did. It never makes an agent wait, and never fails its call. */
import type { Access, Reaching } from "./access.ts";
import { AccessError, type ActionRecord, type AgentIdentity, type Outcome } from "./contracts.ts";

/** What a project says about one call. The rest is known from who called. */
export interface Done {
  /** The name of the tool. */
  action: string;
  outcome: Outcome;
  /** From `traceOf(request)`. */
  trace?: string | null | undefined;
  /** The id of what it was about. Never a title or anything else that somebody wrote. */
  item?: string | null | undefined;
  ms?: number | undefined;
  /** Only the gateway says this. */
  product?: string | undefined;
}

export interface Recorder {
  /** Call it for each tool that an agent used, however that ended. Returns at once. */
  record(agent: AgentIdentity, done: Done): void;
  /**
   * When everything until now was sent or given up, after five seconds at most. For a server that stops:
   * nothing goes on after it.
   */
  recorded(): Promise<void>;
}

/** Where nobody else would read it. */
export const unrecorded: Recorder = { record() {}, recorded: async () => {} };

const TRACE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
/** Agent Kit gives each call a trace, so that what both say about it can be joined. */
export function traceOf(request: Request): string | null {
  const trace = request.headers.get("x-kit-trace");
  return trace && TRACE.test(trace) ? trace.toLowerCase() : null;
}

const MOST_AT_ONCE = 100;
/** While Agent Access is away. More than this is lost, so that memory stays bounded. */
const MOST_WAITING = 5_000;
const PAUSES = [500, 2_000, 8_000];
/**
 * For `recorded()`. Docker kills a server ten seconds after it asked it to stop, and the server needs some
 * of them for the requests that are running.
 */
const LONGEST_STOP = 5_000;
const rest = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

export function createRecorder(
  access: Pick<Access, "call">,
  { waitUntil }: Pick<Reaching, "waitUntil"> = {},
  /** Ends early when the signal says so. */
  pause: (ms: number, signal: AbortSignal) => Promise<void> = rest,
): Recorder {
  const waiting: ActionRecord[] = [];
  let sending: Promise<void> | null = null;
  let resting = new AbortController();
  let giveUp = new AbortController();

  async function send({ signal }: AbortController) {
    let tries = 0;
    let most = MOST_AT_ONCE;
    while (waiting.length) {
      const actions = waiting.slice(0, most);
      try {
        await access.call("record", { actions }, { signal });
      } catch (error) {
        if (signal.aborted) return;
        // Only the server knows how much it takes.
        if (error instanceof AccessError && error.code === "limit" && actions.length > 1) {
          most = Math.ceil(actions.length / 2);
          continue;
        }
        // Of no use to say again. Any other reason can pass, as when the secret was just replaced.
        const never =
          error instanceof AccessError && ["invalid", "limit", "not_found"].includes(error.code);
        const wait = PAUSES[tries++];
        // What is still waiting goes out with the next action, or when the server stops.
        if (!never && wait === undefined) return;
        if (!never && wait !== undefined) {
          resting = new AbortController();
          await pause(wait, resting.signal);
          if (signal.aborted) return;
          continue;
        }
        // It must not hold up the others.
      }
      waiting.splice(0, actions.length);
      if (actions.length === 1) most = MOST_AT_ONCE;
      tries = 0;
    }
  }

  async function start() {
    sending = send(giveUp).finally(() => {
      sending = null;
    });
    waitUntil?.(sending);
    await sending;
  }

  async function sendAll({ signal }: AbortController) {
    // Nothing comes after this, so it does not wait for the next try.
    resting.abort();
    await sending;
    // Agent Access may be back since the last try.
    if (waiting.length && !signal.aborted) await (sending ?? start());
  }

  return {
    record({ organization, person, agent }, { trace = null, item = null, ms, ...done }) {
      if (!organization || waiting.length >= MOST_WAITING) return;
      waiting.push({
        ...{ id: crypto.randomUUID(), at: new Date().toISOString() },
        ...{ organization, person: person.id, connection: agent.id },
        ...{ trace, item, ms: ms === undefined ? null : Math.round(ms), ...done },
      });
      if (sending === null) void start();
    },
    async recorded() {
      const stop = giveUp;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          // What was not sent stays, for a server that goes on after all.
          if (giveUp === stop) giveUp = new AbortController();
          stop.abort();
          resting.abort();
          resolve();
        }, LONGEST_STOP);
      });
      await Promise.race([sendAll(stop), late]);
      clearTimeout(timer);
    },
  };
}
