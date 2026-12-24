/** The few emails this server sends. Without a mail server people pass the links on themselves. */
import { type Account, DAY, tooMany } from "./directory/people.ts";
import { hashToken } from "./ids.ts";
import type { Context, Mail } from "./ports.ts";

/**
 * Names are chosen by whoever sends an invitation, and it goes to a stranger from our address. One that
 * a mail program would turn into a link is left out.
 */
const safe = (name: string, instead: string) => {
  const text = name.replace(/\p{C}/gu, " ").trim();
  // Some look like a dot and count as one. Initials and versions have a single character after it.
  return !text || /:\/\/|\S[.。][^\s.。]{2,}/u.test(text.normalize("NFKC")) ? instead : text;
};

/** Whoever invites is waiting, and a project that asked for them gives up after ten seconds. */
const PATIENCE_MS = 4_000;

/** False when it was not sent, so that the link has to be passed on. */
async function send({ ports }: Context, mail: Mail): Promise<boolean> {
  if (!ports.mail) return false;
  try {
    await ports.mail(mail);
    return true;
  } catch (error) {
    // Not the whole error: it can quote the address.
    const { code, name } = error as { code?: string; name?: string };
    console.error(`An email could not be sent: ${code ?? name ?? "unknown reason"}`);
    return false;
  }
}

export async function mailInvitation(
  ctx: Context,
  by: Account,
  invitation: { email: string; organizationName: string; about: string; url: string },
): Promise<boolean> {
  // Asked first, so that a server without email does not count.
  if (!ctx.ports.mail) return false;
  const { email, organizationName, about, url } = invitation;
  const minutes = DAY / 60_000;
  if (await tooMany(ctx, "mail", by.id, { each: 50, minutes })) return false;
  if (await tooMany(ctx, "mail-to", await hashToken(email), { each: 5, minutes })) return false;
  const who = safe(by.name, "Someone");
  const from = safe(organizationName, "their organization");
  const subject = about
    ? `${who} shared ${safe(about, "something")} with you`
    : `${who} invited you to ${from}`;
  const sent = send(ctx, {
    to: email,
    subject,
    text: `${subject}.

Open this link to accept. It works once, for 14 days, and only for ${email}:
${url}

If you do not know ${who} from ${from}, ignore this email. Nothing happens unless you accept.
`,
  });
  // It may still arrive later, and its link works then too.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), PATIENCE_MS);
  });
  return Promise.race([sent, late]).finally(() => clearTimeout(timer));
}

export const mailSignInLink = (ctx: Context, email: string, url: string) =>
  send(ctx, {
    to: email,
    subject: "Choose a new password",
    text: `Somebody asked for a new password for ${email} at ${new URL(ctx.config.appOrigin).host}.

Open this link to choose one. It works once, for an hour:
${url}

If it was not you, ignore this email. Your password stays as it is.
`,
  });
