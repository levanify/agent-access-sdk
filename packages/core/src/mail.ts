/** The few emails this server sends. Without a mail server people pass the links on themselves. */

import { Console, Effect } from "effect";
import { DAY, tooMany } from "./directory/people.ts";
import type { Account } from "./directory/types.ts";
import { Later, Mailer, Settings } from "./host.ts";
import type { Mail } from "./ports.ts";
import { hashToken } from "./tokens.ts";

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
const PATIENCE = "4 seconds";

/** False when it was not sent, so that the link has to be passed on. */
const send = Effect.fnUntraced(function* (mail: Mail) {
  const mailer = yield* Mailer;
  if (!(yield* mailer.here)) return false;
  return yield* mailer.send(mail).pipe(
    Effect.as(true),
    Effect.catchTag("MailFailed", ({ reason }) =>
      Effect.as(Console.error(`An email could not be sent: ${reason}`), false),
    ),
  );
});

export const mailInvitation = Effect.fn("mail.mailInvitation")(function* (
  by: Account,
  invitation: { email: string; organizationName: string; about: string; url: string },
) {
  // Asked first, so that a server without email does not count.
  if (!(yield* (yield* Mailer).here)) return false;
  const { email, organizationName, about, url } = invitation;
  const minutes = DAY / 60_000;
  if (yield* tooMany("mail", by.id, { each: 50, minutes })) return false;
  if (yield* tooMany("mail-to", yield* hashToken(email), { each: 5, minutes })) return false;
  const who = safe(by.name, "Someone");
  const from = safe(organizationName, "their organization");
  const subject = about
    ? `${who} shared ${safe(about, "something")} with you`
    : `${who} invited you to ${from}`;
  // It may still arrive after we stop waiting, and its link works then too.
  const sent = yield* (yield* Later).begin(
    send({
      to: email,
      subject,
      text: `${subject}.

Open this link to accept. It works once, for 14 days, and only for ${email}:
${url}

If you do not know ${who} from ${from}, ignore this email. Nothing happens unless you accept.
`,
    }),
  );
  return yield* Effect.timeoutOrElse(sent, {
    duration: PATIENCE,
    orElse: () => Effect.succeed(false),
  });
});

export const mailSignInLink = Effect.fn("mail.mailSignInLink")(function* (
  email: string,
  url: string,
) {
  const { appOrigin } = yield* Settings;
  return yield* send({
    to: email,
    subject: "Choose a new password",
    text: `Somebody asked for a new password for ${email} at ${new URL(appOrigin).host}.

Open this link to choose one. It works once, for an hour:
${url}

If it was not you, ignore this email. Your password stays as it is.
`,
  });
});
