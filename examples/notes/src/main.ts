import { readPeople } from "@agent-access/client";
import { createHttpServer } from "@agent-access/node/http";
import { createNotes } from "./app.tsx";
import { bundleShareElement } from "./share-script.ts";
import { openStore } from "./store.ts";

// With OWNER_KEY it runs alone. To share, connect it in Agent Access: address http://localhost:8790,
// sign-in address http://localhost:8790/access/callback, MCP address http://localhost:8790/mcp.
const port = 8790;
const origin = `http://localhost:${port}`;
const people = readPeople(process.env, {
  ...{ project: "notes", origin, resource: `${origin}/mcp`, scopes: ["read", "write"] },
});
const store = openStore(process.env.NOTES_FILE ?? "notes.db");
const notes = createNotes({ people, store, origin, shareScript: await bundleShareElement() });
createHttpServer(notes, { scheme: "http:", trustProxy: false }).listen(port, () => {
  console.log(`Notes: ${origin}`);
});
