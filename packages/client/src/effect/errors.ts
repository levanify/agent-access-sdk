/**
 * What can go wrong and is expected. Each has `status` and `code`, and its `message` says what is wrong and
 * what to do next, so that an answer can be made from it.
 */
import { Schema } from "effect";
import { ERROR_CODES, type ErrorCode } from "../api.ts";

type RefusalCode = Exclude<ErrorCode, "upstream">;
const isRefusal = (code: string): code is RefusalCode =>
  Object.hasOwn(ERROR_CODES, code) && code !== "upstream";
const RefusalCode = Schema.declare(
  (code): code is RefusalCode => typeof code === "string" && isRefusal(code),
  { identifier: "RefusalCode" },
);

/** Agent Access, or the rules of this project, said no. */
export class AccessRefused extends Schema.TaggedError<
  AccessRefused,
  { readonly brand: unique symbol }
>()("AccessRefused", {
  code: RefusalCode,
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  get status(): number {
    return ERROR_CODES[this.code];
  }
}

/** Agent Access gave no answer, or none that can be used. */
export class AccessUnreachable extends Schema.TaggedError<
  AccessUnreachable,
  { readonly brand: unique symbol }
>()("AccessUnreachable", {
  message: Schema.String,
  /** What happened. Never the request, which has the project's secret. */
  cause: Schema.optionalKey(Schema.Defect()),
  /** It was over at once, so that asking again now can help. */
  brief: Schema.optionalKey(Schema.Boolean),
}) {
  readonly code = "upstream";
  readonly status = ERROR_CODES.upstream;
}

/** For the pages of a project: nobody is signed in. */
export class NotSignedIn extends Schema.TaggedError<
  NotSignedIn,
  { readonly brand: unique symbol }
>()("NotSignedIn", { message: Schema.String }) {
  readonly code = "unauthorized";
  readonly status = ERROR_CODES.unauthorized;
}

/** An answer that goes out as it is, such as the one that makes an agent sign in. */
export class Respond extends Schema.TaggedError<Respond, { readonly brand: unique symbol }>()(
  "Respond",
  { response: Schema.instanceOf(Response) },
) {}

/** The settings of the server do not fit together. `message` says which to change. */
export class WrongSettings extends Schema.TaggedError<
  WrongSettings,
  { readonly brand: unique symbol }
>()("WrongSettings", { message: Schema.String }) {}

export type AccessFailure = AccessRefused | AccessUnreachable;

export const refused = (code: RefusalCode, message: string) => new AccessRefused({ code, message });
export const unreachable = (cause: unknown, brief = false) =>
  new AccessUnreachable({
    message: "Agent Access cannot be reached. Try again soon.",
    cause,
    brief,
  });
/** From a code and a message, as they come over the network or from promises. */
export const failureOf = (code: string, message: string, cause?: unknown): AccessFailure => {
  const why = cause === undefined ? {} : { cause };
  if (isRefusal(code)) return new AccessRefused({ code, message, ...why });
  return new AccessUnreachable({ message, ...why });
};
