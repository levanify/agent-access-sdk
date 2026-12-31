/** The API for whoever runs this server: `POST /v1/operator/{operation}`, with the owner key as Bearer. */
import type { OperatorApi, OperatorOperation } from "@agent-access/client";
import type { AccessFailure } from "@agent-access/client/effect";
import { Effect } from "effect";
import { actionsAfter } from "./directory/actions.ts";
import { inviteMember } from "./directory/invitations.ts";
import { createOrganization, everyOrganization } from "./directory/organizations.ts";
import { GUESSES, operatorId, operatorOf, tooMany, usedUp } from "./directory/people.ts";
import { everyPermit, permit, setStandard } from "./directory/products.ts";
import {
  connectProject,
  disconnectProject,
  projectsInFull,
  replaceSecret,
  updateProject,
} from "./directory/projects.ts";
import { type DatabaseFailed, refused } from "./errors.ts";
import { type Database, type Later, type Mailer, type RealClock, Settings } from "./host.ts";
import { answer, refuse, wrong } from "./http/answer.ts";
import { OPERATOR_INPUTS, read } from "./inputs.ts";
import { sameText } from "./tokens.ts";

export const OPERATOR_PATH = "/v1/operator/";

type Work<A> = Effect.Effect<
  A,
  AccessFailure | DatabaseFailed,
  Database | Later | Mailer | RealClock | Settings
>;

const operation = <Name extends OperatorOperation>(
  name: Name,
  run: (given: OperatorApi[Name]["input"]) => Work<OperatorApi[Name]["output"]>,
) => ({
  run: (body: unknown): Work<OperatorApi[Name]["output"]> =>
    Effect.fromResult(read<OperatorApi[Name]["input"]>(OPERATOR_INPUTS[name], body)).pipe(
      Effect.mapError(wrong),
      Effect.flatMap(run),
    ),
});

/** What is done here is done by a person, whose name others see. */
const operator = Effect.fnUntraced(function* () {
  const person = yield* operatorOf();
  if (person) return person;
  const { appOrigin } = yield* Settings;
  return yield* refused(
    "conflict",
    `Nobody runs this server yet. Sign in at ${appOrigin} with the owner key first.`,
  );
});

export const OPERATIONS: Record<OperatorOperation, { run: (body: unknown) => Work<unknown> }> = {
  server: operation(
    "server",
    Effect.fnUntraced(function* () {
      const [person, organizations, projects, permits] = yield* Effect.all(
        [operatorOf(), everyOrganization(), projectsInFull(), everyPermit()],
        { concurrency: 4 },
      );
      return {
        url: (yield* Settings).appOrigin,
        operator: person && { name: person.name, email: person.email },
        organizations: organizations.map(({ id, name }) => ({ id, name })),
        projects,
        permits,
      };
    }),
  ),
  begin: operation(
    "begin",
    Effect.fnUntraced(function* (given) {
      yield* operatorId(given);
      const { name, email } = yield* operator();
      return { name, email };
    }),
  ),
  organization: operation(
    "organization",
    Effect.fnUntraced(function* ({ name }) {
      return { id: yield* createOrganization(yield* operator(), name) };
    }),
  ),
  invite: operation(
    "invite",
    Effect.fnUntraced(function* ({ organization, ...person }) {
      return yield* inviteMember(yield* operator(), organization, person);
    }),
  ),
  connect: operation(
    "connect",
    Effect.fnUntraced(function* (project) {
      return yield* connectProject(yield* operator(), project);
    }),
  ),
  update: operation(
    "update",
    Effect.fnUntraced(function* ({ id, ...project }) {
      yield* updateProject(yield* operator(), id, project);
      return {};
    }),
  ),
  secret: operation(
    "secret",
    Effect.fnUntraced(function* ({ id }) {
      return { secret: yield* replaceSecret(yield* operator(), id) };
    }),
  ),
  disconnect: operation(
    "disconnect",
    Effect.fnUntraced(function* ({ id }) {
      yield* disconnectProject(yield* operator(), id);
      return {};
    }),
  ),
  permit: operation(
    "permit",
    Effect.fnUntraced(function* (wanted) {
      yield* permit(yield* operator(), wanted);
      return {};
    }),
  ),
  standard: operation(
    "standard",
    Effect.fnUntraced(function* (wanted) {
      yield* setStandard(yield* operator(), wanted);
      return {};
    }),
  ),
  actions: operation("actions", actionsAfter),
};
const isOperation = (name: string): name is OperatorOperation => Object.hasOwn(OPERATIONS, name);

export const operatorApi = Effect.fn("operator")(function* (request: Request) {
  const name = new URL(request.url).pathname.slice(OPERATOR_PATH.length);
  if (!isOperation(name)) return refuse("not_found", "There is no such address.", 404);
  if (request.method !== "POST") return refuse("invalid", "Use POST.", 405, { Allow: "POST" });
  // Counted with the guesses on the sign-in page. Only wrong keys count, because one setup asks often.
  if (yield* usedUp("sign-in", request, GUESSES))
    return refuse("too_many", "Too many tries. Wait 15 minutes, then try again.", 429);
  const key = /^Bearer +(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  if (!(yield* sameText(key, (yield* Settings).ownerKey))) {
    yield* tooMany("sign-in", request, GUESSES);
    return refuse("unauthorized", "That is not the owner key.", 401, {
      "WWW-Authenticate": 'Bearer realm="agent-access"',
    });
  }
  return yield* answer(request, (body) => OPERATIONS[name].run(body));
});
