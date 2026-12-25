/** The API for projects: `POST /v1/{operation}`, with the project's id and secret as Basic auth. */
import {
  AccessError,
  type Api,
  type ErrorCode,
  type Operation,
  type Principal,
} from "@agent-access/client";
import { z } from "zod";
import { readText } from "./auth/request.ts";
import { agentOf, passFor, reachableFor } from "./directory/connections.ts";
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
import { json } from "./http/respond.ts";
import type { Context } from "./ports.ts";

const Id = z.string().min(1).max(100);
const Text = z.string().max(300);
const isPrincipal = (text: string): text is Principal =>
  /^(everyone|(person|group|organization|invite):\w+|member:\w+:\w+)$/.test(text);

const gone = () => new AccessError("not_found", "There is no such person.");

const operation = <Name extends Operation>(
  _name: Name,
  input: z.ZodType<Api[Name]["input"]>,
  run: (ctx: Context, project: Project, given: Api[Name]["input"]) => Promise<Api[Name]["output"]>,
) => ({
  run: (ctx: Context, project: Project, body: unknown) => run(ctx, project, input.parse(body)),
});

const OPERATIONS: Record<
  Operation,
  { run: (ctx: Context, project: Project, body: unknown) => Promise<unknown> }
> = {
  identity: operation("identity", z.object({ person: Id }), async (ctx, _, { person }) => {
    const identity = await identityOf(ctx, person);
    if (!identity) throw gone();
    return identity;
  }),
  agent: operation(
    "agent",
    z.object({ token: z.string().min(1).max(500) }),
    async (ctx, project, { token }) => {
      const identity = await agentOf(ctx, project, token);
      if (!identity)
        throw new AccessError("not_found", "This token is not valid for this project any more.");
      return identity;
    },
  ),
  search: operation(
    "search",
    z.object({ person: Id, organization: Id, text: Text }),
    (ctx, _, input) => search(ctx, input),
  ),
  describe: operation(
    "describe",
    z.object({
      principals: z.array(z.string().max(300).refine(isPrincipal, "Not a principal.")).max(500),
    }),
    (ctx, _, { principals }) => describe(ctx, principals),
  ),
  members: operation(
    "members",
    z.object({
      principals: z.array(z.string().max(300).refine(isPrincipal, "Not a principal.")).max(200),
    }),
    (ctx, _, { principals }) => membersOf(ctx, principals),
  ),
  rules: operation("rules", z.object({ organization: Id }), (ctx, _, { organization }) =>
    rulesOfOrganization(ctx, organization),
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
      const by = await personById(ctx, input.person);
      if (!by) throw gone();
      const to = URL.canParse(input.returnTo) ? new URL(input.returnTo) : null;
      if (to?.origin !== new URL(project.url).origin)
        throw new AccessError("invalid", "returnTo must be a full address on the project's host.");
      return inviteToItem(ctx, by, { ...input, returnTo: to.href });
    },
  ),
  reachable: operation("reachable", z.object({ person: Id }), (ctx, project, { person }) =>
    reachableFor(ctx, project, person),
  ),
  pass: operation(
    "pass",
    z.object({ person: Id, resource: z.string().max(2_000) }),
    (ctx, project, input) => passFor(ctx, project, input),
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
    reserve,
  ),
  settle: operation("settle", z.object({ id: Id, credits: z.number() }), settle),
};

const refuse = (code: ErrorCode, message: string, status: number, headers = {}) =>
  json({ error: { code, message } }, status, headers);

export async function api(ctx: Context, request: Request): Promise<Response> {
  const name = new URL(request.url).pathname.slice("/v1/".length);
  if (!Object.hasOwn(OPERATIONS, name))
    return refuse("not_found", "There is no such address.", 404);
  if (request.method !== "POST") return refuse("invalid", "Use POST.", 405, { Allow: "POST" });
  const project = await authenticate(ctx, request);
  if (!project)
    return refuse("unauthorized", "Send the project's id and secret as Basic auth.", 401, {
      "WWW-Authenticate": 'Basic realm="agent-access"',
    });
  try {
    const body: unknown = JSON.parse(await readText(request));
    return json(await OPERATIONS[name as Operation].run(ctx, project, body));
  } catch (error) {
    if (error instanceof AccessError) return refuse(error.code, error.message, error.status);
    if (error instanceof SyntaxError) return refuse("invalid", "The body must be JSON.", 400);
    if (error instanceof z.ZodError) {
      const [issue] = error.issues;
      return refuse("invalid", `${issue?.path.join(".") || "The body"}: ${issue?.message}`, 400);
    }
    throw error;
  }
}
