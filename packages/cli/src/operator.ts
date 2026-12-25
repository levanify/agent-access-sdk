/** Agent Access, as whoever runs it reaches it from a program. */
import {
  AccessError,
  ERROR_CODES,
  type ErrorCode,
  type Failure,
  type OperatorApi,
  type OperatorOperation,
} from "@agent-access/client";

export interface Operator {
  /** The address it was reached at. People may know it by another: ask `server`. */
  readonly address: string;
  /** Fails with an `AccessError` that says what to do. */
  call<Name extends OperatorOperation>(
    operation: Name,
    input: OperatorApi[Name]["input"],
  ): Promise<OperatorApi[Name]["output"]>;
}

const isLocal = (host: string) =>
  host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]";

/** The owner key goes with each request, so it never leaves this computer without encryption. */
export function readServer(text: string): string {
  const url = URL.canParse(text.trim()) ? new URL(text.trim()) : null;
  if (!url || !/^https?:$/.test(url.protocol))
    throw new AccessError("invalid", "Give the full address, such as https://access.example.com.");
  if (url.protocol === "http:" && !isLocal(url.hostname))
    throw new AccessError("invalid", `Use https:// for ${url.host}: the owner key is sent to it.`);
  return url.origin;
}

export function connectOperator(to: {
  url: string;
  ownerKey: string;
  fetch?: typeof fetch;
}): Operator {
  const address = readServer(to.url);
  return {
    address,
    async call(operation, input) {
      let response: Response;
      try {
        response = await (to.fetch ?? fetch)(`${address}/v1/operator/${operation}`, {
          method: "POST",
          headers: { authorization: `Bearer ${to.ownerKey}`, "content-type": "application/json" },
          body: JSON.stringify(input),
          redirect: "error",
          signal: AbortSignal.timeout(20_000),
        });
      } catch {
        throw new AccessError("upstream", `Agent Access does not answer at ${address}.`);
      }
      const body: unknown = await response.json().catch(() => null);
      if (response.ok && body) return body as OperatorApi[typeof operation]["output"];
      const error = (body as Failure | null)?.error;
      if (error && Object.hasOwn(ERROR_CODES, error.code) && !isUnknown(operation, error.code))
        throw new AccessError(error.code as ErrorCode, error.message);
      throw new AccessError(
        "upstream",
        `${address} is not an Agent Access that this command can set up. Is it an older version?`,
      );
    },
  };
}
/** Older servers know no operator, and say of its address that it is not there. */
const isUnknown = (operation: OperatorOperation, code: string) =>
  operation === "server" && code === "not_found";
