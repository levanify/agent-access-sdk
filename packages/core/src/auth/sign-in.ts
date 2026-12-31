/** Signing in and out, with the owner key, a password, a link or a provider. */
import { Effect } from "effect";
import { batch } from "../db/database.ts";
import {
  checkPassword,
  expiredRows,
  GUESSES,
  hasOperator,
  isStillPassword,
  operatorId,
  personOfLink,
  readEmail,
  signInLinkFor,
  tooMany,
  useSignInLink,
} from "../directory/people.ts";
import { noAnswer } from "../errors.ts";
import { type Host, Later, Mailer, Settings } from "../host.ts";
import { readForm } from "../http/form.ts";
import { redirect, returnUrl } from "../http/respond.ts";
import { mailSignInLink } from "../mail.ts";
import type { Config } from "../ports.ts";
import { hashToken, sameText } from "../tokens.ts";
import { type Button, message, page } from "./replies.ts";
import { asked, currentPerson, Servers } from "./servers.ts";

export { currentPerson };
/** What everything in this folder uses, at most. */
export type Needs = Host | Servers;

/** People choose a password only where nobody else can say who they are. */
export const hasPasswords = ({ providers }: Config) => providers.length === 0;
export const buttons = ({ providers }: Config, returnTo: string): Button[] =>
  providers.map(({ id, label }) => ({
    label,
    href: `/signin/with/${id}?return=${encodeURIComponent(returnTo)}`,
  }));
export const lastPart = ({ pathname }: URL) => pathname.slice(pathname.lastIndexOf("/") + 1);
export const deadLink = () =>
  message(
    404,
    "This link no longer works",
    "Links work once, for a limited time. Ask the person who sent it for a new one.",
  );
export const askToSignIn = ({ appOrigin }: Config, { pathname, search }: URL) =>
  redirect(`${appOrigin}/signin?return=${encodeURIComponent(pathname + search)}`);

/** After the answer. Tidying is optional: if it fails, the next sign-in or token does it. */
export const tidy = Effect.fnUntraced(function* () {
  yield* (yield* Later).after(
    expiredRows().pipe(
      Effect.flatMap(batch),
      Effect.catchTag("DatabaseFailed", () => Effect.void),
    ),
  );
});

export const startSession = Effect.fn("auth.startSession")(function* (
  request: Request,
  userId: string,
  returnTo: string | null,
) {
  const { appOrigin } = yield* Settings;
  const server = yield* (yield* Servers).agents;
  const { headers } = yield* asked(() =>
    server.api.startSession({
      body: { userId },
      headers: request.headers,
      returnHeaders: true,
    }),
  );
  yield* tidy();
  return redirect(returnUrl(returnTo, appOrigin), headers);
});

/**
 * For whoever chose or gave this password. Null when it is not theirs any more: somebody who took the
 * account back meanwhile has ended only the sessions there were.
 */
export const startSessionWith = Effect.fnUntraced(function* (
  request: Request,
  entered: { id: string; hash: string },
  returnTo: string | null,
) {
  const response = yield* startSession(request, entered.id, returnTo);
  return (yield* isStillPassword(entered)) ? response : null;
});

const signInPage = Effect.fnUntraced(function* (
  returnTo: string | null,
  problem?: { text: string; status: number },
) {
  const config = yield* Settings;
  const path = returnUrl(returnTo, config.appOrigin).slice(config.appOrigin.length);
  return page("signIn", {
    returnTo: path,
    firstUse: !(yield* hasOperator()),
    providers: buttons(config, path),
    open: config.signUp === "anyone",
    canMail: yield* (yield* Mailer).here,
    leadsTo: projectBehind(path, config.appOrigin),
    problem,
  });
});
/** Only says where a form on our own page may lead. Whether the address is right is checked later. */
const projectBehind = (path: string, appOrigin: string): URL | null => {
  const { pathname, searchParams } = new URL(path, appOrigin);
  const to = searchParams.get("redirect_uri") ?? "";
  return pathname === "/oauth2/authorize" && URL.canParse(to) ? new URL(to) : null;
};

export const showSignIn = Effect.fn("auth.showSignIn")(function* (request: Request, url: URL) {
  const returnTo = url.searchParams.get("return");
  return (yield* currentPerson(request))
    ? redirect(returnUrl(returnTo, (yield* Settings).appOrigin))
    : yield* signInPage(returnTo);
});

/**
 * Counted before looking at what was sent, so that many guesses at once do not slip through. The
 * limit for an address is high: whoever reaches it from many networks keeps its owner out too.
 */
const guessing = Effect.fnUntraced(function* (request: Request, email?: string) {
  if (yield* tooMany("sign-in", request, GUESSES)) return true;
  if (email === undefined) return false;
  return yield* tooMany("sign-in-to", yield* hashToken(email), { each: 1000, minutes: 60 });
});
const WAIT = { text: "Too many tries. Wait 15 minutes, then try again.", status: 429 };

export const signIn = Effect.fn("auth.signIn")(function* (request: Request) {
  const config = yield* Settings;
  const form = yield* readForm(request);
  const returnTo = form.get("return");
  const email = (form.get("email") ?? "").trim().toLowerCase();
  if (form.get("with") === "owner-key") {
    if (yield* guessing(request)) return yield* signInPage(returnTo, WAIT);
    if (!(yield* sameText(form.get("key") ?? "", config.ownerKey)))
      return yield* signInPage(returnTo, { text: "That is not the owner key.", status: 403 });
    const operator = yield* operatorId({ name: form.get("name") ?? "", email });
    return yield* startSession(request, operator, returnTo);
  }
  if (!hasPasswords(config)) return yield* signInPage(returnTo);
  if (yield* guessing(request, email)) return yield* signInPage(returnTo, WAIT);
  const found = yield* checkPassword(email, form.get("password") ?? "");
  const started = found && (yield* startSessionWith(request, found, returnTo));
  if (started) return started;
  return yield* signInPage(returnTo, {
    text: "That address and password do not match.",
    status: 403,
  });
});

export const showForgot = () => Effect.succeed(page("forgot", {}));
export const askForLink = Effect.fn("auth.askForLink")(function* (request: Request) {
  const { appOrigin } = yield* Settings;
  const form = yield* readForm(request);
  const read = yield* readEmail(form.get("email") ?? "").pipe(
    Effect.map((email) => ({ email })),
    Effect.catchTag("AccessRefused", (refusal) => Effect.succeed({ problem: refusal.message })),
  );
  if ("problem" in read) return page("forgot", { problem: { text: read.problem, status: 400 } });
  const { email } = read;
  if (yield* tooMany("forgot", request, { each: 10, minutes: 60 }))
    return page("forgot", {
      problem: { text: "Too many tries. Wait an hour, then try again.", status: 429 },
    });
  // After the answer, which is the same either way: neither it nor its delay says who has an account.
  yield* (yield* Later).after(
    Effect.gen(function* () {
      if (yield* tooMany("forgot-of", yield* hashToken(email), { each: 5, minutes: 60 })) return;
      const token = yield* signInLinkFor(email);
      if (token) yield* mailSignInLink(email, `${appOrigin}/signin/link/${token}`);
    }),
  );
  return message(
    200,
    "Look at your email",
    "If there is an account with that address, a link to choose a new password is on its way. It works for an hour.",
  );
});

export const signInOutside = (id: string) =>
  Effect.fn("auth.signInOutside")(function* (_: Request, url: URL) {
    const { appOrigin } = yield* Settings;
    const server = yield* (yield* Servers).outside;
    const { headers, response } = yield* asked(() =>
      server.api.signInSocial({
        body: { provider: id, callbackURL: returnUrl(url.searchParams.get("return"), appOrigin) },
        returnHeaders: true,
      }),
    );
    if (!response.url) return yield* noAnswer("The sign-in provider did not answer.");
    return redirect(response.url, headers);
  });
export const comeBack = Effect.fn("auth.comeBack")(function* (
  { headers }: Request,
  { pathname, search }: URL,
) {
  const { appOrigin } = yield* Settings;
  const server = yield* (yield* Servers).outside;
  return yield* asked(() =>
    server.handler(new Request(`${appOrigin}${pathname}${search}`, { headers })),
  );
});

const personBehind = Effect.fnUntraced(function* (url: URL) {
  return hasPasswords(yield* Settings) ? yield* personOfLink(lastPart(url)) : null;
});
export const showLink = Effect.fn("auth.showLink")(function* (_: Request, url: URL) {
  const person = yield* personBehind(url);
  return person ? page("link", { email: person.email }) : deadLink();
});
export const answerLink = Effect.fn("auth.answerLink")(function* (request: Request, url: URL) {
  const form = yield* readForm(request);
  const person = yield* personBehind(url);
  if (!person) return deadLink();
  const { chosen, problem } = yield* useSignInLink(lastPart(url), form.get("password") ?? "").pipe(
    Effect.map((made) => ({ chosen: made, problem: undefined })),
    Effect.catchTag("AccessRefused", ({ message: text }) =>
      Effect.succeed({ chosen: null, problem: text }),
    ),
  );
  if (problem !== undefined) return page("link", { email: person.email, problem });
  return (chosen && (yield* startSessionWith(request, chosen, null))) ?? deadLink();
});

export const signOut = Effect.fn("auth.signOut")(function* (request: Request) {
  yield* readForm(request);
  const server = yield* (yield* Servers).agents;
  const { headers } = yield* asked(() =>
    server.api.signOut({ headers: request.headers, returnHeaders: true }),
  );
  return redirect(`${(yield* Settings).appOrigin}/signin`, headers);
});
