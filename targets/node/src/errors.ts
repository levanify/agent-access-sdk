/** What can go wrong on this computer, beside what the server itself expects. */
import { Schema } from "effect";

/** Something of the system or a library failed. The start reports `cause` as it was. */
export class SystemFailed extends Schema.TaggedError<
  SystemFailed,
  { readonly brand: unique symbol }
>()("SystemFailed", { cause: Schema.Defect() }) {}
export const failed = (cause: unknown) => new SystemFailed({ cause });
