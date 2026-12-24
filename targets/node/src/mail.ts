import type { SendMail } from "@agent-access/core";
import { createTransport } from "nodemailer";

/** For each step, so that a mail server which stops answering does not hold a connection open. */
const PATIENCE_MS = 10_000;

export interface MailSettings {
  /** `smtps://user:password@smtp.example.com`, or `smtp://` for STARTTLS. */
  url: string;
  from: string;
}

export function openMail({ url, from }: MailSettings): SendMail {
  const { protocol, hostname, port, username, password } = new URL(url);
  const secure = protocol === "smtps:";
  const local = hostname === "localhost" || hostname === "127.0.0.1";
  const transport = createTransport({
    host: hostname,
    port: Number(port) || (secure ? 465 : 587),
    secure,
    // Links that sign people in never cross a network in the open.
    requireTLS: !secure && !local,
    ignoreTLS: !secure && local,
    ...(username && {
      auth: { user: decodeURIComponent(username), pass: decodeURIComponent(password) },
    }),
    connectionTimeout: PATIENCE_MS,
    greetingTimeout: PATIENCE_MS,
    socketTimeout: PATIENCE_MS,
  });
  return async (mail) => {
    await transport.sendMail({ from, ...mail });
  };
}
