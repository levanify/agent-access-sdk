/** What this server wrote as JSON into its own tables. Any other form there is a bug of ours. */
import { Result, Schema } from "effect";

const anything = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Unknown));
const texts = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Array(Schema.String)));

export const stored = (text: string): unknown => Result.getOrThrow(anything(text));
export const storedTexts = (text: string): string[] => [...Result.getOrThrow(texts(text))];
