/** What can go wrong and is expected. `message` of a refusal says what is wrong and what to do next. */
import { AccessRefused, AccessUnreachable } from "@agent-access/client/effect";
import { Schema } from "effect";

/** This server said no. */
export const refused = (code: AccessRefused["code"], message: string) =>
  new AccessRefused({ code, message });
/** Another server gave no answer that can be used. */
export const noAnswer = (message: string) => new AccessUnreachable({ message });

/** The CHECK on `guards` failed, whatever the database calls that error, which is `cause`. */
export class GuardFailed extends Schema.TaggedError<
  GuardFailed,
  { readonly brand: unique symbol }
>()("GuardFailed", { cause: Schema.optionalKey(Schema.Defect()) }) {}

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

/** better-auth said no, for example because a page was open too long. */
export class SignInRefused extends Schema.TaggedError<
  SignInRefused,
  { readonly brand: unique symbol }
>()("SignInRefused", { status: Schema.Finite }) {}

/** better-auth did not do what it was asked. Nobody outside hears why. */
export class SignInFailed extends Schema.TaggedError<
  SignInFailed,
  { readonly brand: unique symbol }
>()("SignInFailed", { cause: Schema.Defect() }) {}

/** Something the person starting the server must fix. The message says which variable to set. */
export class SettingsWrong extends Schema.TaggedError<
  SettingsWrong,
  { readonly brand: unique symbol }
>()("SettingsWrong", { message: Schema.String }) {}
