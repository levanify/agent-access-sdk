/** Listens, and stops in a way that loses nothing. */
import type { Server } from "node:http";
import { Effect } from "effect";
import { failed, type SystemFailed } from "../errors.ts";

/** For the requests that are running when the server stops. Somebody may never send the rest of one. */
const PATIENCE = "5 seconds";

/** Stops accepting when the scope closes, and gives running requests a moment. */
export const listening = (server: Server, port: number) =>
  Effect.acquireRelease(
    Effect.callback<number, SystemFailed>((resume) => {
      server.once("error", (error) => resume(Effect.fail(failed(error))));
      server.listen(port, () => {
        const address = server.address();
        resume(Effect.succeed(typeof address === "object" && address ? address.port : port));
      });
    }),
    () => stop(server),
  );

const stop = Effect.fnUntraced(function* (server: Server) {
  // Otherwise a connection that has just been answered stays open for minutes, and so do we.
  server.keepAliveTimeout = 1;
  const closed = Effect.callback<void>((resume) => {
    server.close(() => resume(Effect.void));
  });
  const late = Effect.andThen(
    Effect.sleep(PATIENCE),
    Effect.sync(() => server.closeAllConnections()),
  );
  yield* Effect.scoped(Effect.andThen(Effect.forkScoped(late), closed));
});
