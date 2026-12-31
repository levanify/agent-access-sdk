/** The API for projects: `POST /v1/{operation}`, with the project's id and secret as Basic auth. */

import type { Api, Operation } from "@agent-access/client";
import type { AccessFailure } from "@agent-access/client/effect";
import { Effect, Result } from "effect";
import { recordActions } from "./directory/actions.ts";
import { agentOf, productsFor } from "./directory/agents.ts";
import { passFor, reachableFor } from "./directory/connections.ts";
import { reserve, settle } from "./directory/credits.ts";
import {
  describe,
  identityOf,
  membersOf,
  rulesOfOrganization,
  search,
} from "./directory/identity.ts";
import { inviteToItem } from "./directory/invitations.ts";
import { personById } from "./directory/people.ts";
import { authenticate } from "./directory/projects.ts";
import type { Project } from "./directory/types.ts";
import { type DatabaseFailed, refused } from "./errors.ts";
import type { RealClock } from "./host.ts";
import { Audit, type Database, type Later, type Mailer, realTime, type Settings } from "./host.ts";
import { answer, refuse, wrong } from "./http/answer.ts";
import { Action, Actions, PROJECT_INPUTS, read } from "./inputs.ts";
import { OPERATOR_PATH, operatorApi } from "./operator.ts";

type Work<A> = Effect.Effect<
  A,
  AccessFailure | DatabaseFailed,
  Database | Later | Mailer | RealClock | Settings
>;

/** Stores what it can: a product drops everything that it sent together with one that is refused. */
const record = Effect.fnUntraced(function* (project: Project, body: unknown) {
  const { actions } = yield* Effect.mapError(Effect.fromResult(read(Actions, body)), wrong);
  const each = actions.map((one) => read(Action, one));
  const good = each.filter(Result.isSuccess).map(({ success }) => success);
  if (good.length) yield* recordActions(project, good);
  for (const [at, one] of each.entries())
    if (Result.isFailure(one))
      return yield* wrong(
        one.failure && { ...one.failure, path: ["actions", at, ...one.failure.path] },
      );
  return {};
});

const gone = () => refused("not_found", "There is no such person.");

const operation = <Name extends Exclude<Operation, "record">>(
  name: Name,
  run: (project: Project, given: Api[Name]["input"]) => Work<Api[Name]["output"]>,
) => ({
  run: (project: Project, body: unknown): Work<Api[Name]["output"]> =>
    Effect.fromResult(read<Api[Name]["input"]>(PROJECT_INPUTS[name], body)).pipe(
      Effect.mapError(wrong),
      Effect.flatMap((given) => run(project, given)),
    ),
});

export const OPERATIONS: Record<
  Operation,
  { run: (project: Project, body: unknown) => Work<unknown> }
> = {
  identity: operation(
    "identity",
    Effect.fnUntraced(function* (_, { person }) {
      const identity = yield* identityOf(person);
      if (!identity) return yield* gone();
      return identity;
    }),
  ),
  agent: operation(
    "agent",
    Effect.fnUntraced(function* (project, { token }) {
      const identity = yield* agentOf(project, token);
      if (!identity)
        return yield* refused("not_found", "This token is not valid for this project any more.");
      return identity;
    }),
  ),
  search: operation("search", (_, input) => search(input)),
  describe: operation("describe", (_, { principals }) => describe(principals)),
  members: operation("members", (_, { principals, offset }) => membersOf(principals, offset)),
  rules: operation("rules", (_, { organization }) => rulesOfOrganization(organization)),
  invite: operation(
    "invite",
    Effect.fnUntraced(function* (project, input) {
      const by = yield* personById(input.person);
      if (!by) return yield* gone();
      const to = URL.canParse(input.returnTo) ? new URL(input.returnTo) : null;
      if (to?.origin !== new URL(project.url).origin)
        return yield* refused("invalid", "returnTo must be a full address on the project's host.");
      return yield* inviteToItem(by, { ...input, returnTo: to.href });
    }),
  ),
  reachable: operation("reachable", (project, { person }) => reachableFor(project, person)),
  products: operation("products", productsFor),
  record: { run: record },
  pass: operation("pass", passFor),
  reserve: operation("reserve", reserve),
  settle: operation("settle", settle),
};
const isOperation = (name: string): name is Operation => Object.hasOwn(OPERATIONS, name);

export const api = Effect.fn("api")(function* (request: Request) {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith(OPERATOR_PATH)) return yield* operatorApi(request);
  const name = pathname.slice("/v1/".length);
  if (!isOperation(name)) return refuse("not_found", "There is no such address.", 404);
  if (request.method !== "POST") return refuse("invalid", "Use POST.", 405, { Allow: "POST" });
  const project = yield* authenticate(request);
  if (!project)
    return refuse("unauthorized", "Send the project's id and secret as Basic auth.", 401, {
      "WWW-Authenticate": 'Basic realm="agent-access"',
    });
  const start = yield* realTime;
  const response = yield* answer(request, (body) => OPERATIONS[name].run(project, body));
  const trace = request.headers.get("x-kit-trace");
  const end = yield* realTime;
  yield* (yield* Audit).told({
    ...(trace && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(trace) ? { trace } : {}),
    operation: name,
    project: project.id,
    status: response.status,
    ms: end.getTime() - start.getTime(),
  });
  return response;
});
