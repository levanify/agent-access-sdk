import { once } from "node:events";
import { type AddressInfo, createServer, type Server } from "node:net";
import { afterEach, expect, test } from "vitest";
import { openMail } from "../src/mail.ts";

let server: Server | undefined;
afterEach(() => server?.close());

/** The least a mail server says. Keeps what it was told. */
async function mailServer() {
  const heard: string[] = [];
  server = createServer((socket) => {
    let reading = false;
    socket.write("220 here\r\n");
    socket.on("data", (chunk) => {
      for (const line of chunk.toString().split("\r\n").filter(Boolean)) {
        heard.push(line);
        if (reading && line !== ".") continue;
        if (line === "DATA") socket.write("354 go on\r\n");
        else if (line.startsWith("AUTH")) socket.write("235 welcome\r\n");
        else if (line.startsWith("EHLO")) socket.write("250-here\r\n250 AUTH PLAIN\r\n");
        else if (line.startsWith("QUIT")) socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
        reading = line === "DATA";
      }
    });
    socket.on("error", () => {});
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return { port: (server.address() as AddressInfo).port, heard };
}
const mail = {
  to: "mia@example.com",
  subject: "Zoë invited you",
  text: "Open https://a.example/x",
};

test("sends plain text with the name and password from the address", async () => {
  const { port, heard } = await mailServer();
  const send = openMail({
    url: `smtp://me%40x:p%2Fw@127.0.0.1:${port}`,
    from: "Agent Kit <hello@kit.example>",
  });
  await send(mail);
  const auth = heard.find((line) => line.startsWith("AUTH PLAIN"))?.split(" ")[2] ?? "";
  expect(Buffer.from(auth, "base64").toString()).toBe("\0me@x\0p/w");
  expect(heard).toContain("MAIL FROM:<hello@kit.example>");
  expect(heard).toContain("RCPT TO:<mia@example.com>");
  expect(heard).toContain("Open https://a.example/x");
});

test("does not send where the connection cannot be encrypted, except on this computer", async () => {
  const { port, heard } = await mailServer();
  // The same server under a name that is not known as this computer's.
  const send = openMail({ url: `smtp://[::ffff:127.0.0.1]:${port}`, from: "a@b.example" });
  await expect(send(mail)).rejects.toThrow();
  expect(heard.join()).not.toContain("mia@example.com");
});
