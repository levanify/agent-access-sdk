/** The API for whoever runs this server: `POST /v1/operator/{operation}`, with the owner key as Bearer. */

import {
  AccessError,
  type OperatorApi,
  type OperatorOperation,
  PROJECT_KINDS,
  type Principal,
  SCOPES,
} from "@agent-access/client";
import { z } from "zod";
import { actionsAfter } from "./directory/actions.ts";
import { inviteMember } from "./directory/invitations.ts";
import { createOrganization, everyOrganization } from "./directory/organizations.ts";
import {
  type Account,
  GUESSES,
  operatorId,
  operatorOf,
  tooMany,
  usedUp,
} from "./directory/people.ts";
import { everyPermit, permit, setStandard } from "./directory/products.ts";
import {
  connectProject,
  disconnectProject,
  projectsInFull,
  replaceSecret,
  updateProject,
} from "./directory/projects.ts";
import { answer, refuse } from "./http/answer.ts";
import { sameText } from "./ids.ts";
import type { Context } from "./ports.ts";
import { ask } from "./promises.ts";

export const OPERATOR_PATH = "/v1/operator/";

const Id = z.string().min(1).max(100);
const Address = z.string().max(2_000);
const Project = z.object({
  name: z.string().max(300),
  url: Address,
  callback: Address,
  resource: Address.nullable(),
  scopes: z.array(z.enum(SCOPES)),
  kind: z.enum(PROJECT_KINDS).optional(),
  handle: z.string().max(20).optional(),
});
const isPermitted = (text: string): text is Principal =>
  /^(organization:\w+|group:\w+|member:\w+:\w+)$/.test(text);

const operation = <Name extends OperatorOperation>(
  _name: Name,
  input: z.ZodType<OperatorApi[Name]["input"]>,
  run: (ctx: Context, given: OperatorApi[Name]["input"]) => Promise<OperatorApi[Name]["output"]>,
) => ({ run: (ctx: Context, body: unknown) => run(ctx, input.parse(body)) });

/** What is done here is done by a person, whose name others see. */
async function operator(ctx: Context): Promise<Account> {
  const person = await ask(ctx, operatorOf());
  if (!person)
    throw new AccessError(
      "conflict",
      `Nobody runs this server yet. Sign in at ${ctx.config.appOrigin} with the owner key first.`,
    );
  return person;
}

export const OPERATIONS: Record<
  OperatorOperation,
  { run: (ctx: Context, body: unknown) => Promise<unknown> }
> = {
  server: operation("server", z.object({}), async (ctx) => {
    const [person, organizations, projects, permits] = await Promise.all([
      ask(ctx, operatorOf()),
      ask(ctx, everyOrganization()),
      ask(ctx, projectsInFull()),
      ask(ctx, everyPermit()),
    ]);
    return {
      url: ctx.config.appOrigin,
      operator: person && { name: person.name, email: person.email },
      organizations: organizations.map(({ id, name }) => ({ id, name })),
      projects,
      permits,
    };
  }),
  begin: operation(
    "begin",
    z.object({ name: z.string().max(300), email: z.string().max(300) }),
    async (ctx, given) => {
      await ask(ctx, operatorId(given));
      const { name, email } = await operator(ctx);
      return { name, email };
    },
  ),
  organization: operation(
    "organization",
    z.object({ name: z.string().max(300) }),
    async (ctx, { name }) => ({
      id: await ask(ctx, createOrganization(await operator(ctx), name)),
    }),
  ),
  invite: operation(
    "invite",
    z.object({
      organization: Id,
      email: z.string().max(300),
      role: z.enum(["admin", "member"]),
    }),
    async (ctx, { organization, ...person }) =>
      ask(ctx, inviteMember(await operator(ctx), organization, person)),
  ),
  connect: operation("connect", Project, async (ctx, project) =>
    ask(ctx, connectProject(await operator(ctx), project)),
  ),
  update: operation("update", Project.extend({ id: Id }), async (ctx, { id, ...project }) => {
    await ask(ctx, updateProject(await operator(ctx), id, project));
    return {};
  }),
  secret: operation("secret", z.object({ id: Id }), async (ctx, { id }) => ({
    secret: await ask(ctx, replaceSecret(await operator(ctx), id)),
  })),
  disconnect: operation("disconnect", z.object({ id: Id }), async (ctx, { id }) => {
    await ask(ctx, disconnectProject(await operator(ctx), id));
    return {};
  }),
  permit: operation(
    "permit",
    z.object({
      project: Id,
      principal: z
        .string()
        .max(300)
        .refine(isPermitted, "Name an organization, a group or a member."),
      scopes: z.array(z.enum(SCOPES)),
    }),
    async (ctx, wanted) => {
      await ask(ctx, permit(await operator(ctx), wanted));
      return {};
    },
  ),
  standard: operation(
    "standard",
    z.object({
      project: Id,
      scopes: z.array(z.enum(SCOPES)),
      existing: z.boolean().optional(),
    }),
    async (ctx, wanted) => {
      await ask(ctx, setStandard(await operator(ctx), wanted));
      return {};
    },
  ),
  actions: operation(
    "actions",
    z.object({ organization: Id, after: z.string().max(200).optional() }),
    (ctx, input) => ask(ctx, actionsAfter(input)),
  ),
};

export async function operatorApi(ctx: Context, request: Request): Promise<Response> {
  const name = new URL(request.url).pathname.slice(OPERATOR_PATH.length);
  if (!Object.hasOwn(OPERATIONS, name))
    return refuse("not_found", "There is no such address.", 404);
  if (request.method !== "POST") return refuse("invalid", "Use POST.", 405, { Allow: "POST" });
  // Counted with the guesses on the sign-in page. Only wrong keys count, because one setup asks often.
  if (await ask(ctx, usedUp("sign-in", request, GUESSES)))
    return refuse("too_many", "Too many tries. Wait 15 minutes, then try again.", 429);
  const key = /^Bearer +(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  if (!(await sameText(key, ctx.config.ownerKey))) {
    await ask(ctx, tooMany("sign-in", request, GUESSES));
    return refuse("unauthorized", "That is not the owner key.", 401, {
      "WWW-Authenticate": 'Bearer realm="agent-access"',
    });
  }
  return answer(request, (body) => OPERATIONS[name as OperatorOperation].run(ctx, body));
}
