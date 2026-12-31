/**
 * A small pooler that does to its clients what PgBouncer does in transaction mode: it refuses settings
 * of a connection, and lends a server only from the first message of a transaction to its end. The next
 * transaction gets another one. What would outlive a transaction ends up in `refused`.
 */
import { once } from "node:events";
import { type AddressInfo, createServer, type Socket } from "node:net";
import pg from "pg";

/** What PgBouncer takes from a client that connects. */
const KNOWN = ["user", "database", "client_encoding", "application_name"];
const LASTING =
  /(?:^|;)\s*(?:SET(?!\s+(?:LOCAL|TRANSACTION))|LISTEN|DISCARD|PREPARE|DECLARE)\b|pg_(?:try_)?advisory_(?:lock|unlock)|\bTEMP(?:ORARY)?\s+TABLE\b/i;

const message = (type: string, body: Buffer) => {
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const READY = message("Z", Buffer.from("I"));
const HELLO = Buffer.concat([message("R", Buffer.alloc(4)), READY]);
const SSL_REQUEST = 80877103;

/** Calls `take` with each whole message. The first one of a client has no type. */
function messages(take: (type: string, whole: Buffer) => void, typed = true) {
  let rest: Buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    rest = Buffer.concat([rest, chunk]);
    for (;;) {
      const from = typed ? 1 : 0;
      if (rest.length < from + 4) return;
      const end = from + rest.readInt32BE(from);
      if (rest.length < end) return;
      const whole = rest.subarray(0, end);
      rest = rest.subarray(end);
      const type = typed ? String.fromCharCode(whole[0] as number) : "";
      if (!typed && whole.readInt32BE(4) !== SSL_REQUEST) typed = true;
      take(type, whole);
    }
  };
}

/** Lets the driver sign in, and then takes its connection over. */
async function openServer(url: string): Promise<Socket> {
  const client = new pg.Client(url);
  client.on("error", () => {});
  await client.connect();
  const { stream } = (client as unknown as { connection: { stream: Socket } }).connection;
  stream.removeAllListeners("data");
  return stream;
}

export async function startPooler(url: string, size: number) {
  const refused: string[] = [];
  const servers = await Promise.all(Array.from({ length: size }, () => openServer(url)));
  // Whoever was given back first is lent first, so one client meets all of them.
  const free = [...servers];
  const waiting: ((server: Socket) => void)[] = [];
  const clients = new Set<Socket>();

  // Without this, on Linux each small answer waits 40 ms for the client to confirm the one before.
  const listener = createServer({ noDelay: true }, (client) => {
    clients.add(client);
    let lent: Promise<Socket> | null = null;
    const giveBack = (server: Socket) => {
      server.removeAllListeners("data");
      lent = null;
      const next = waiting.shift();
      if (next) next(server);
      else free.push(server);
    };
    const borrow = async () => {
      const server = free.shift() ?? (await new Promise<Socket>((done) => waiting.push(done)));
      server.on(
        "data",
        messages((type, whole) => {
          client.write(whole);
          if (type === "Z" && whole[5] === "I".charCodeAt(0)) giveBack(server);
        }),
      );
      return server;
    };
    const greet = (whole: Buffer) => {
      if (whole.readInt32BE(4) === SSL_REQUEST) return void client.write("N");
      const words = whole.toString("utf8", 8).split("\0");
      const unknown = words.filter((word, at) => at % 2 === 0 && word && !KNOWN.includes(word));
      if (!unknown.length) return void client.write(HELLO);
      const text = `unsupported startup parameter: ${unknown.join(", ")}`;
      refused.push(text);
      client.end(message("E", Buffer.from(`SFATAL\0C08P01\0M${text}\0\0`)));
    };
    client.on(
      "data",
      messages((type, whole) => {
        if (type === "") return greet(whole);
        if (type === "X") return void client.end();
        if (type === "P" || type === "Q") {
          const [first = "", second = ""] = whole.toString("utf8", 5).split("\0");
          const text = type === "P" ? second : first;
          if (LASTING.test(text) || (type === "P" && first)) refused.push(text);
        }
        lent ??= borrow();
        void lent.then((server) => server.write(whole));
      }, false),
    );
    client.on("error", () => {});
    client.on("close", () => clients.delete(client));
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address() as AddressInfo;
  return {
    /** Everything that PgBouncer would refuse, or forget when the transaction ends. */
    refused,
    url: Object.assign(new URL(url), { host: `127.0.0.1:${port}` }).href,
    async close() {
      for (const client of clients) client.destroy();
      await new Promise((done) => listener.close(done));
      for (const server of servers) server.destroy();
    },
  };
}
