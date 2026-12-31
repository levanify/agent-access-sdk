/** The same notes for agents. An agent sees what its person sees in one organization. */
import type { Principal } from "@agent-access/client";
import { type AccessFailure, Caller } from "@agent-access/client/effect";
import {
  action,
  Invalid,
  NotAllowed,
  NotFound,
  nothing,
  product,
  Unavailable,
} from "@agent-kit/product/effect";
import { Effect, Schema } from "effect";
import { Notes, open } from "./notes.ts";

const Note = Schema.Struct({
  ...{ id: Schema.String, organization: Schema.String },
  ...{ title: Schema.String, body: Schema.String },
});

const listNotes = action({
  name: "list_notes",
  description: "Lists notes.",
  scope: "read",
  input: nothing,
  answer: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
  errors: [],
  run: Effect.fn("listNotes")(function* () {
    const { principals } = yield* Caller;
    return (yield* Notes).listFor(principals).map(({ id, title }) => ({ id, title }));
  }),
});

const readNote = action({
  name: "read_note",
  description: "Reads one note.",
  scope: "read",
  input: { id: Schema.String },
  answer: Note,
  errors: [NotFound],
  run: Effect.fn("readNote")(function* ({ id }) {
    const { identity } = yield* Caller;
    return (yield* open(id, identity).pipe(
      Effect.catchTags({ AccessRefused: noAnswer, AccessUnreachable: noAnswer }),
    )).note;
  }),
});
/** Who may open it could not be found out. */
const noAnswer = ({ message }: AccessFailure) => new Unavailable({ message });

const createNote = action({
  name: "create_note",
  description: "Creates a note that belongs to your person.",
  scope: "write",
  input: { title: Schema.String.check(Schema.isMinCodePoints(1)), body: Schema.String },
  answer: Note,
  errors: [Invalid],
  run: Effect.fn("createNote")(function* (input) {
    const { organization, person } = yield* Caller;
    if (!organization) return yield* new Invalid({ message: "Connect for an organization first." });
    const owner: Principal = `member:${organization}:${person.id}`;
    return (yield* Notes).create({ organization, ...input }, owner);
  }),
});

export const notesProduct = product({
  ...{ name: "notes", version: "0.1.0" },
  actions: [listNotes, readNote, createNote],
  refusals: {
    scope: ({ scope }) =>
      new NotAllowed({ message: `You may not ${scope}. Your person decides that.` }),
    // In plain words, without a code.
    tool: ({ message }) => ({ isError: true, content: [{ type: "text", text: message }] }),
  },
});
