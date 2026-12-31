/** Questions to whoever sits in front of the terminal. */
import * as ask from "@clack/prompts";
import { Effect, Result } from "effect";
import { serverOf } from "../address.ts";
import { failed, Left } from "../errors.ts";

const needed = (value: string | undefined) => (value?.trim() ? undefined : "This is needed.");
const checked = (value: string | undefined) => {
  const server = serverOf(value ?? "");
  return Result.isFailure(server) ? server.failure.message : undefined;
};

const isAnswer = <A>(answer: A): answer is Exclude<A, symbol> => typeof answer !== "symbol";
/** Fails with `Left` when somebody presses Escape or Ctrl+C. */
const answered = <A>(question: () => Promise<A>) =>
  Effect.tryPromise({ try: question, catch: failed }).pipe(
    Effect.flatMap((answer) => (isAnswer(answer) ? Effect.succeed(answer) : new Left())),
  );

export const word = (message: string) => answered(() => ask.text({ message, validate: needed }));
export const secret = (message: string) =>
  answered(() => ask.password({ message, validate: needed }));
export const address = (message: string, help: { initialValue?: string; placeholder?: string }) =>
  answered(() => ask.text({ message, validate: checked, ...help }));
export const choice = <Value>(message: string, options: ask.Option<Value>[]) =>
  answered(() => ask.select({ message, options }));
export const several = <Value>(
  message: string,
  options: ask.Option<Value>[],
  initialValues: Value[],
) => answered(() => ask.multiselect({ message, options, initialValues, required: false }));
export const yes = (message: string) =>
  answered(() => ask.confirm({ message, initialValue: false }));

export const tell = (message: string) => Effect.sync(() => ask.log.info(message));
export const goodbye = Effect.sync(() => ask.cancel("Stopped."));
