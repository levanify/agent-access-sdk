/** Answers of Agent Access that are good for a minute, and longer while it cannot be reached. */
import { Clock, Duration, Effect, type Exit } from "effect";
import type { AccessFailure } from "./errors.ts";
import { endOf, type WaitUntil } from "./together.ts";

const FRESH = Duration.toMillis("1 minute");
/** How long an answer still counts when Agent Access cannot be reached. */
const USABLE = Duration.toMillis("10 minutes");
/** Between two tries while it cannot be reached. */
const PAUSE = Duration.toMillis("5 seconds");
const MOST_REMEMBERED = 10_000;

interface Known<Value> {
  readonly value: Value;
  readonly at: number;
  readonly askAgain: number;
  /** Which question it answers. An answer can be overtaken by that to a later one. */
  readonly question: number;
}
interface Asked<Value> {
  readonly answer: Promise<Exit.Exit<Value, AccessFailure>>;
}

/** Asks once for everybody who wants the same at that moment. `fresh` asks again now. */
export const remember = <Question, Value>(options: {
  /** Two questions with the same key get the same answer, so no two different ones may share it. */
  readonly keyOf: (question: Question) => string;
  readonly load: (question: Question, first: boolean) => Effect.Effect<Value, AccessFailure>;
  readonly waitUntil: WaitUntil | undefined;
}) => {
  let questions = 0;
  const known = new Map<string, Known<Value>>();
  const running = new Map<string, Asked<Value>>();
  const keep = (key: string, answer: Known<Value>) => {
    known.delete(key);
    known.set(key, answer);
    // The oldest answer stands first.
    for (const oldest of known.keys()) {
      if (known.size <= MOST_REMEMBERED) break;
      known.delete(oldest);
    }
    return answer.value;
  };

  const ask = Effect.fnUntraced(
    function* (key: string, about: Question) {
      const at = yield* Clock.currentTimeMillis;
      const question = ++questions;
      const value = yield* options.load(about, !known.has(key));
      const later = known.get(key);
      if (later && later.question > question) return later.value;
      return keep(key, { value, at, askAgain: at + FRESH, question });
    },
    (asked, key) =>
      Effect.catchTag(
        asked,
        "AccessUnreachable",
        Effect.fnUntraced(function* (error) {
          const now = yield* Clock.currentTimeMillis;
          const last = known.get(key);
          if (!last || now - last.at > USABLE) return yield* error;
          known.set(key, { ...last, askAgain: now + PAUSE });
          return last.value;
        }),
      ),
  );

  /** It goes on when whoever asked first has left, because others may wait for it. Ten seconds end it. */
  const begin = Effect.fnUntraced(function* (key: string, about: Question) {
    const fiber = yield* Effect.forkDetach(ask(key, about));
    const asked = { answer: endOf(fiber, options.waitUntil) };
    running.set(key, asked);
    fiber.addObserver(() => {
      if (running.get(key) === asked) running.delete(key);
    });
    return asked;
  });

  return Effect.fnUntraced(function* (about: Question, fresh: boolean) {
    const key = options.keyOf(about);
    const last = known.get(key);
    if (last && !fresh && (yield* Clock.currentTimeMillis) < last.askAgain) return last.value;
    // What started before could still answer with how it was before, so `fresh` never waits for that.
    const asked = (fresh ? undefined : running.get(key)) ?? (yield* begin(key, about));
    return yield* yield* Effect.promise(() => asked.answer);
  });
};
