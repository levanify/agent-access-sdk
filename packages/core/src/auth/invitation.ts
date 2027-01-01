/** Opening and accepting an invitation, also for somebody who has no account yet. */
import { Effect } from "effect";
import { accept, invitationOf } from "../directory/invitations.ts";
import {
  createWithPassword,
  personByEmail,
  personById,
  readName,
  taken,
} from "../directory/people.ts";
import type { Invitation } from "../directory/types.ts";
import { Settings } from "../host.ts";
import { readForm } from "../http/form.ts";
import { redirect } from "../http/respond.ts";
import { page } from "./replies.ts";
import { currentPerson } from "./servers.ts";
import {
  askToSignIn,
  buttons,
  deadLink,
  hasPasswords,
  lastPart,
  startSessionWith,
} from "./sign-in.ts";

/** Whoever holds an invitation can make an account for its address, unless it has one. */
const mayCreate = Effect.fnUntraced(function* (invitation: Invitation) {
  if (!hasPasswords(yield* Settings)) return false;
  const existing = yield* personByEmail(invitation.email);
  return !existing || (invitation.byOperator && !existing.confirmed);
});

export const showInvitation = Effect.fn("auth.showInvitation")(function* (
  request: Request,
  url: URL,
) {
  return yield* invitationPage(request, url);
});
const invitationPage = Effect.fnUntraced(function* (request: Request, url: URL, problem?: string) {
  const invitation = yield* invitationOf(lastPart(url));
  if (!invitation) return deadLink();
  return page("invitation", {
    invitation,
    person: yield* currentPerson(request),
    providers: buttons(yield* Settings, url.pathname),
    create: yield* mayCreate(invitation),
    signIn: `/signin?return=${encodeURIComponent(url.pathname)}`,
    problem,
  });
});

const join = Effect.fnUntraced(function* (
  request: Request,
  url: URL,
  form: URLSearchParams,
  invitation: Invitation,
) {
  const config = yield* Settings;
  const token = lastPart(url);
  const after = invitation.returnTo || `${config.appOrigin}/`;
  const person = yield* currentPerson(request);
  if (person) {
    yield* accept(person, token);
    return redirect(after);
  }
  if (!(yield* mayCreate(invitation))) return askToSignIn(config, url);
  const name = yield* readName(form.get("name") ?? "", "yourself");
  const chosen = yield* createWithPassword(
    { email: invitation.email, name },
    form.get("password") ?? "",
    invitation.byOperator,
  );
  const created = yield* personById(chosen.id);
  if (!created) return deadLink();
  yield* accept(created, token);
  const response = yield* startSessionWith(request, chosen, null);
  if (!response) return yield* taken();
  response.headers.set("Location", after);
  return response;
});

export const answerInvitation = Effect.fn("auth.answerInvitation")(function* (
  request: Request,
  url: URL,
) {
  const form = yield* readForm(request);
  const invitation = yield* invitationOf(lastPart(url));
  if (!invitation) return deadLink();
  const again = ({ message }: { message: string }) => invitationPage(request, url, message);
  return yield* join(request, url, form, invitation).pipe(
    Effect.catchTags({ AccessRefused: again, AccessUnreachable: again }),
  );
});
