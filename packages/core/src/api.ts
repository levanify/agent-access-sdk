/** The API for projects: `POST /v1/{operation}`, with the project's id and secret as Basic auth. */

import {
  AccessError,
  type Api,
  type Operation,
  OUTCOMES,
  type Principal,
} from "@agent-access/client";
import { z } from "zod";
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
import { authenticate, type Project } from "./directory/projects.ts";
import { answer, refuse } from "./http/answer.ts";
import { OPERATOR_PATH, operatorApi } from "./operator.ts";
import type { Context } from "./ports.ts";
import { ask } from "./promises.ts";

/** Without control characters: Postgres cannot store some of them. */
const Id = z
  .string()
  .min(1)
  .max(100)
  .regex(/^\P{Cc}+$/u);
const Text = z.string().max(300);
const isPrincipal = (text: string): text is Principal =>
  /^(everyone|(person|group|organization|invite):\w+|member:\w+:\w+)$/.test(text);

/** Fields that are not here are left out: products are updated apart, and may say more one day. */
const Action = z.object({
  ...{ id: z.uuid(), at: z.iso.datetime(), organization: Id, person: Id, connection: Id },
  // As `traceOf` in the client reads it. It comes from a header, so anybody can send one.
  trace: z.guid().nullable(),
  action: z.string().regex(/^[\w.-]{1,128}$/),
  outcome: z.enum(OUTCOMES),
  item: z
    .string()
    .max(200)
    .regex(/^\P{Cc}*$/u)
    .nullable(),
  ms: z.int().min(0).max(86_400_000).nullable(),
  product: z.string().max(20).optional(),
});
const Actions = z.object({ actions: z.array(z.unknown()).min(1).max(100) });

/** Stores what it can: a product drops everything that it sent together with one that is refused. */
async function record(ctx: Context, project: Project, body: unknown) {
  const read = Actions.parse(body).actions.map((one) => Action.safeParse(one));
  const actions = read.flatMap(({ data }) => data ?? []);
  if (actions.length) await ask(ctx, recordActions(project, actions));
  for (const [at, { error }] of read.entries())
    if (error)
      throw new z.ZodError(
        error.issues.map((issue) => ({ ...issue, path: ["actions", at, ...issue.path] })),
      );
  return {};
}

const gone = () => new AccessError("not_found", "There is no such person.");

const operation = <Name extends Operation>(
  _name: Name,
  input: z.ZodType<Api[Name]["input"]>,
  run: (ctx: Context, project: Project, given: Api[Name]["input"]) => Promise<Api[Name]["output"]>,
) => ({
  run: (ctx: Context, project: Project, body: unknown) => run(ctx, project, input.parse(body)),
});

export const OPERATIONS: Record<
  Operation,
  { run: (ctx: Context, project: Project, body: unknown) => Promise<unknown> }
> = {
  identity: operation("identity", z.object({ person: Id }), async (ctx, _, { person }) => {
    const identity = await ask(ctx, identityOf(person));
    if (!identity) throw gone();
    return identity;
  }),
  agent: operation(
    "agent",
    z.object({ token: z.string().min(1).max(500) }),
    async (ctx, project, { token }) => {
      const identity = await ask(ctx, agentOf(project, token));
      if (!identity)
        throw new AccessError("not_found", "This token is not valid for this project any more.");
      return identity;
    },
  ),
  search: operation(
    "search",
    z.object({ person: Id, organization: Id, text: Text }),
    (ctx, _, input) => ask(ctx, search(input)),
  ),
  describe: operation(
    "describe",
    z.object({
      principals: z.array(z.string().max(300).refine(isPrincipal, "Not a principal.")).max(500),
    }),
    (ctx, _, { principals }) => ask(ctx, describe(principals)),
  ),
  members: operation(
    "members",
    z.object({
      offset: z.int().min(0).max(10000000).optional(),
      principals: z.array(z.string().max(300).refine(isPrincipal, "Not a principal.")).max(200),
    }),
    (ctx, _, { principals, offset }) => ask(ctx, membersOf(principals, offset)),
  ),
  rules: operation("rules", z.object({ organization: Id }), (ctx, _, { organization }) =>
    ask(ctx, rulesOfOrganization(organization)),
  ),
  invite: operation(
    "invite",
    z.object({
      person: Id,
      organization: Id,
      email: Text,
      about: Text,
      returnTo: z.string().max(2_000),
    }),
    async (ctx, project, input) => {
      const by = await ask(ctx, personById(input.person));
      if (!by) throw gone();
      const to = URL.canParse(input.returnTo) ? new URL(input.returnTo) : null;
      if (to?.origin !== new URL(project.url).origin)
        throw new AccessError("invalid", "returnTo must be a full address on the project's host.");
      return ask(ctx, inviteToItem(by, { ...input, returnTo: to.href }));
    },
  ),
  reachable: operation("reachable", z.object({ person: Id }), (ctx, project, { person }) =>
    ask(ctx, reachableFor(project, person)),
  ),
  products: operation(
    "products",
    z.object({ token: z.string().min(1).max(500), handle: z.string().max(20).optional() }),
    (ctx, project, input) => ask(ctx, productsFor(project, input)),
  ),
  record: { run: record },
  pass: operation(
    "pass",
    z.object({ person: Id, resource: z.string().max(2_000) }),
    (ctx, project, input) => ask(ctx, passFor(project, input)),
  ),
  reserve: operation(
    "reserve",
    z.object({
      organization: Id,
      person: Id.nullable(),
      reference: z.string().min(1).max(200),
      what: z.string().min(1).max(200),
      credits: z.number(),
      minutes: z
        .number()
        .int()
        .min(1)
        .max(24 * 60),
    }),
    (ctx, project, input) => ask(ctx, reserve(project, input)),
  ),
  settle: operation("settle", z.object({ id: Id, credits: z.number() }), (ctx, project, input) =>
    ask(ctx, settle(project, input)),
  ),
};

export async function api(ctx: Context, request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith(OPERATOR_PATH)) return operatorApi(ctx, request);
  const name = pathname.slice("/v1/".length);
  if (!Object.hasOwn(OPERATIONS, name))
    return refuse("not_found", "There is no such address.", 404);
  if (request.method !== "POST") return refuse("invalid", "Use POST.", 405, { Allow: "POST" });
  const project = await ask(ctx, authenticate(request));
  if (!project)
    return refuse("unauthorized", "Send the project's id and secret as Basic auth.", 401, {
      "WWW-Authenticate": 'Basic realm="agent-access"',
    });
  const start = Date.now();
  const response = await answer(request, (body) =>
    OPERATIONS[name as Operation].run(ctx, project, body),
  );
  if (ctx.ports.audit) {
    try {
      const trace = request.headers.get("x-kit-trace");
      ctx.ports.audit({
        ...(trace && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(trace) ? { trace } : {}),
        operation: name,
        project: project.id,
        status: response.status,
        ms: Date.now() - start,
      });
    } catch {
      /* Failures in diagnostics cannot turn a committed request into a retry. */
    }
  }
  return response;
}
