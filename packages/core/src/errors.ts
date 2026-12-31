/** What can go wrong and is expected. `message` of a refusal says what is wrong and what to do next. */
import { AccessRefused, AccessUnreachable } from "@agent-access/client/effect";
import { Schema } from "effect";

/** This server said no. */
export const refused = (code: AccessRefused["code"], message: string) =>
  new AccessRefused({ code, message });
/** Another server gave no answer that can be used. */
export const noAnswer = (message: string) => new AccessUnreachable({ message });

/** Drivers throw this when the CHECK on `guards` fails, whatever their database calls that error. */
export class GuardFailed extends Schema.TaggedError<
  GuardFailed,
  { readonly brand: unique symbol }
>()("GuardFailed", {}) {}

/** The database did not do what it was asked. Nobody outside hears why. */
export class DatabaseFailed extends Schema.TaggedError<
  DatabaseFailed,
  { readonly brand: unique symbol }
>()("DatabaseFailed", { cause: Schema.Defect() }) {}

/** The mail server did not take it. `reason` never quotes the address. */
export class MailFailed extends Schema.TaggedError<MailFailed, { readonly brand: unique symbol }>()(
  "MailFailed",
  { reason: Schema.String },
) {}
