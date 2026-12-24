/** The same notes for agents. An agent sees what its person sees in one organization. */
import {
  AccessError,
  type AgentIdentity,
  type People,
  type Principal,
  type Scope,
} from "@agent-access/client";
import {
  createMcpHandler,
  isLegacyRequest,
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Notes } from "./app.tsx";

export async function answerAgent(notes: Notes, people: People, request: Request) {
  const agent = await people.agent(request);
  if (agent instanceof Response) return agent;
  if (!(await isLegacyRequest(request)))
    return createMcpHandler(() => toolsFor(notes, agent), { legacy: "reject" }).fetch(request);
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await toolsFor(notes, agent).connect(transport);
  return transport.handleRequest(request);
}

function toolsFor(notes: Notes, agent: AgentIdentity): McpServer {
  const server = new McpServer({ name: "notes", version: "0.1.0" });
  const answer = async (scope: Scope, work: () => Promise<unknown>) => {
    try {
      if (!agent.scopes.includes(scope))
        throw new AccessError("forbidden", `You may not ${scope}. Your person decides that.`);
      return { content: [{ type: "text" as const, text: JSON.stringify(await work()) }] };
    } catch (error) {
      if (!(error instanceof AccessError)) throw error;
      return { isError: true, content: [{ type: "text" as const, text: error.message }] };
    }
  };
  server.registerTool(
    "list_notes",
    { description: "Lists notes.", inputSchema: z.object({}) },
    () =>
      answer("read", async () =>
        notes.store.listFor(agent.principals).map(({ id, title }) => ({ id, title })),
      ),
  );
  server.registerTool(
    "read_note",
    { description: "Reads one note.", inputSchema: z.object({ id: z.string() }) },
    ({ id }) => answer("read", async () => (await notes.open(id, agent)).note),
  );
  server.registerTool(
    "create_note",
    {
      description: "Creates a note that belongs to your person.",
      inputSchema: z.object({ title: z.string().min(1), body: z.string() }),
    },
    (input) =>
      answer("write", async () => {
        const organization = agent.organization;
        if (!organization) throw new AccessError("invalid", "Connect for an organization first.");
        const owner: Principal = `member:${organization}:${agent.person.id}`;
        return notes.store.create({ organization, ...input }, owner);
      }),
  );
  return server;
}
