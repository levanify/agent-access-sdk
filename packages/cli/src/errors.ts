/** What can go wrong and is expected, beside what the client knows. */
import type { ConnectedProject } from "@agent-access/client";
import { Schema } from "effect";

/** Whoever typed the command has to change something. `message` says what. */
export class Told extends Schema.TaggedError<Told, { readonly brand: unique symbol }>()("Told", {
  message: Schema.String,
}) {}
export const told = (message: string) => new Told({ message });

/** Somebody pressed Escape or Ctrl+C at a question. */
export class Left extends Schema.TaggedError<Left, { readonly brand: unique symbol }>()(
  "Left",
  {},
) {}

/** A file, the network or the program that called us failed. `cause` is reported as it was. */
export class SystemFailed extends Schema.TaggedError<
  SystemFailed,
  { readonly brand: unique symbol }
>()("SystemFailed", { cause: Schema.Defect() }) {}
export const failed = (cause: unknown) => new SystemFailed({ cause });

/** It is connected, and nobody here has its secret. A new one would stop whoever uses the one it has. */
export class SecretNeeded extends Schema.TaggedError<
  SecretNeeded,
  { readonly brand: unique symbol }
>()("SecretNeeded", {
  project: Schema.declare(
    (value): value is ConnectedProject =>
      typeof value === "object" && value !== null && "id" in value && "name" in value,
  ),
}) {}
