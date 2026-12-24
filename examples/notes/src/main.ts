import { connectAccess, readAccessSettings } from "@agent-access/client";
import { createHttpServer } from "@agent-access/node/http";
import { createNotes } from "./app.tsx";
import { bundleShareElement } from "./share-script.ts";
import { openStore } from "./store.ts";

const settings = readAccessSettings(process.env);
if (!settings) {
  console.error(
    "Start Agent Access, connect this project there (address http://localhost:8790, sign-in address http://localhost:8790/access/callback, MCP address http://localhost:8790/mcp), and set the three AGENT_ACCESS_ values it shows.",
  );
  process.exit(1);
}
const port = 8790;
const notes = createNotes({
  access: connectAccess(settings),
  store: openStore(process.env.NOTES_FILE ?? "notes.db"),
  origin: `http://localhost:${port}`,
  shareScript: await bundleShareElement(),
});
createHttpServer(notes, { scheme: "http:", trustProxy: false }).listen(port, () => {
  console.log(`Notes: http://localhost:${port}`);
});
