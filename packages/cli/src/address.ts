/** Where Agent Access is, and when the owner key may go there. */
import { AccessRefused } from "@agent-access/client/effect";
import { Result } from "effect";

const isLocal = (host: string) =>
  host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]";
const invalid = (message: string) => Result.fail(new AccessRefused({ code: "invalid", message }));

/** The owner key goes with each request, so it never leaves this computer without encryption. */
export function serverOf(text: string): Result.Result<string, AccessRefused> {
  const url = URL.canParse(text.trim()) ? new URL(text.trim()) : null;
  if (!url || !/^https?:$/.test(url.protocol))
    return invalid("Give the full address, such as https://access.example.com.");
  if (url.protocol === "http:" && !isLocal(url.hostname))
    return invalid(`Use https:// for ${url.host}: the owner key is sent to it.`);
  return Result.succeed(url.origin);
}
