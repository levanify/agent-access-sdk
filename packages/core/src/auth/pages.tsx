import type { Child } from "@agent-kit/product/html/jsx-runtime";
import type { Invitation } from "../directory/invitations.ts";
import type { OrganizationSummary } from "../directory/organizations.ts";
import type { Account } from "../directory/people.ts";
import type { Project } from "../directory/projects.ts";
import { Field, htmlPage, Permission, Problem } from "../portal/layout.tsx";
import type { AgentScope } from "./server.ts";

interface Button {
  label: string;
  href: string;
}
const Providers = ({ providers }: { providers: Button[] }) => (
  <>
    {providers.map(({ label, href }) => (
      <a class="button main" href={href}>
        Continue with {label}
      </a>
    ))}
  </>
);
const narrow = (title: string, children: Child, status = 200, formsLeadTo: URL | null = null) =>
  htmlPage({ title, person: null, children }, { status, formsLeadTo });

const NewPassword = () => (
  <Field
    label="Password"
    name="password"
    type="password"
    autocomplete="new-password"
    minlength={10}
    maxlength={200}
    required
    hint="At least 10 characters."
  />
);

export function signInPage(page: {
  returnTo: string;
  /** Nobody runs this server yet: ask who they are along with the owner key. */
  firstUse: boolean;
  /** Empty on a server where people have passwords. */
  providers: Button[];
  /** Strangers may make an account by signing in. */
  open: boolean;
  /** People can ask for a new password themselves. */
  canMail: boolean;
  /** Where the person ends up after signing in, when that is a project. */
  leadsTo: URL | null;
  problem?: { text: string; status: number } | undefined;
}): Promise<Response> {
  const { returnTo, firstUse, providers, open, canMail, leadsTo, problem } = page;
  const passwords = providers.length === 0;
  const ownerForm = (
    <form method="post" action="/signin" class="stack">
      <input type="hidden" name="return" value={returnTo} />
      <input type="hidden" name="with" value="owner-key" />
      <Field
        label="Owner key"
        name="key"
        type="password"
        autocomplete="off"
        required
        hint="OWNER_KEY in this server's settings."
      />
      {firstUse && (
        <>
          <Field label="Your name" name="name" autocomplete="name" maxlength={100} required />
          <Field
            label="Your email"
            id="owner-email"
            name="email"
            type="email"
            autocomplete="email"
            required
          />
        </>
      )}
      <button type="submit" class="main">
        {firstUse ? "Set up this server" : "Sign in with the owner key"}
      </button>
    </form>
  );
  if (firstUse)
    return narrow(
      "Set up this server",
      <div class="stack">
        <h1>Set up this server</h1>
        <Problem text={problem?.text} />
        <p>The first person to enter the owner key runs this server.</p>
        {ownerForm}
      </div>,
      problem?.status,
      leadsTo,
    );
  return narrow(
    "Sign in",
    <div class="stack">
      <h1>Sign in</h1>
      <Problem text={problem?.text} />
      <Providers providers={providers} />
      {passwords && (
        <form method="post" action="/signin" class="stack">
          <input type="hidden" name="return" value={returnTo} />
          <Field label="Email" name="email" type="email" autocomplete="username" required />
          <Field
            label="Password"
            name="password"
            type="password"
            autocomplete="current-password"
            required
          />
          <button type="submit" class="main">
            Sign in
          </button>
        </form>
      )}
      {passwords && canMail && <a href="/signin/forgot">Forgot your password?</a>}
      <p class="quiet">
        {passwords && canMail
          ? "New here? Open the invitation you were sent."
          : passwords
            ? "New here? Open the invitation you were sent. If you forgot your password, ask whoever runs this server for a new link."
            : open
              ? "New here? Signing in makes your account."
              : "You need an invitation, or an account of an organization that uses this server."}
      </p>
      <details>
        <summary>I run this server</summary>
        <div class="inside">{ownerForm}</div>
      </details>
    </div>,
    problem?.status,
    leadsTo,
  );
}

export const forgotPage = (problem?: { text: string; status: number }) =>
  narrow(
    "Forgot your password?",
    <form method="post" class="stack">
      <h1>Forgot your password?</h1>
      <Problem text={problem?.text} />
      <p>We send you a link to choose a new one.</p>
      <Field label="Email" name="email" type="email" autocomplete="username" required />
      <button type="submit" class="main">
        Send the link
      </button>
      <a href="/signin">Back to sign in</a>
    </form>,
    problem?.status,
  );

export const linkPage = (link: { email: string; problem?: string | undefined }) =>
  narrow(
    "Choose a new password",
    <form method="post" class="stack">
      <h1>Choose a new password</h1>
      <Problem text={link.problem} />
      <p>
        For <strong>{link.email}</strong>. You will be signed out everywhere else.
      </p>
      <NewPassword />
      <button type="submit" class="main">
        Save and sign in
      </button>
    </form>,
    link.problem ? 400 : 200,
  );

/** Opening an invitation changes nothing: mail scanners and chat previews open links too. */
export function invitationPage(page: {
  invitation: Invitation;
  person: Account | null;
  providers: Button[];
  /** Whoever holds the link may make the account here. */
  create: boolean;
  signIn: string;
  problem?: string | undefined;
}): Promise<Response> {
  const { invitation, person, providers, create, signIn, problem } = page;
  const what = invitation.role ? (
    <>
      Join <strong>{invitation.organizationName}</strong>
    </>
  ) : (
    <>
      Open <strong>{invitation.about}</strong>
    </>
  );
  const matches = person?.email === invitation.email;
  return narrow(
    "Invitation",
    <div class="stack">
      <h1>{what}</h1>
      <Problem text={problem} />
      <p>
        {invitation.invitedBy || "Someone"} from {invitation.organizationName} invited{" "}
        <strong>{invitation.email}</strong>.
      </p>
      {person ? (
        <>
          {!matches && (
            <p>
              You are signed in as <strong>{person.email}</strong>, so this one is not for you. Sign
              out to use the other account.
            </p>
          )}
          {matches ? (
            <form method="post">
              <button type="submit" class="main">
                Accept
              </button>
            </form>
          ) : (
            <form method="post" action="/signout">
              <button type="submit" class="main">
                Sign out
              </button>
            </form>
          )}
        </>
      ) : providers.length ? (
        <>
          <p>Sign in with that address first.</p>
          <Providers providers={providers} />
        </>
      ) : create ? (
        <form method="post" class="stack">
          <Field label="Your name" name="name" autocomplete="name" maxlength={100} required />
          <NewPassword />
          <button type="submit" class="main">
            Make an account and accept
          </button>
        </form>
      ) : (
        <a class="button main" href={signIn}>
          Sign in to accept
        </a>
      )}
    </div>,
    problem ? 400 : 200,
    invitation.returnTo ? new URL(invitation.returnTo) : null,
  );
}

export const messagePage = (status: number, title: string, message: string) =>
  narrow(
    title,
    <div class="stack">
      <h1>{title}</h1>
      <p>{message}</p>
      <a class="button main" href="/">
        Go to the start page
      </a>
    </div>,
    status,
  );

export function consentPage(page: {
  person: Account;
  organizations: OrganizationSummary[];
  project: Project;
  clientName: string;
  /** Host that vouches for the client's identity. Null when it registered itself. */
  verifiedHost: string | null;
  redirectUri: URL;
  products: Choice[] | undefined;
  scopes: AgentScope[];
  /** Signed by better-auth. Sent back untouched with the answer. */
  request: string;
}): Promise<Response> {
  const { redirectUri: to, project, organizations } = page;
  // The server accepts plain http only for this computer.
  const local = to.protocol === "http:";
  const web = local || to.protocol === "https:";
  return narrow(
    "Allow access",
    <form method="post" action="/oauth2/consent" class="stack">
      <h1>
        Allow {page.clientName} to use {project.name}?
      </h1>
      <p>
        {page.verifiedHost ? (
          <>
            This app is published by <strong>{page.verifiedHost}</strong>.
          </>
        ) : (
          <>The app chose this name itself. We cannot check it.</>
        )}{" "}
        Your answer goes to{" "}
        {local ? (
          <>
            <strong>a program on this computer</strong> ({to.host})
          </>
        ) : web ? (
          <strong>{to.host}</strong>
        ) : (
          <>
            the app on this device that opens <strong>{to.protocol}</strong> links
          </>
        )}
        . Continue only if you just started connecting from there.
      </p>
      {page.products ? (
        <Products choices={page.products} />
      ) : (
        <WorksFor organizations={organizations} />
      )}
      <fieldset>
        <legend>It will be able to</legend>
        {page.scopes.map((scope) => (
          // What Kit publishes, everybody can see. That takes a choice, not a missed checkbox.
          <Permission scope={scope} checked={!page.products || scope !== "publish"} />
        ))}
      </fieldset>
      <p class="quiet">
        Never more than you can do yourself. You are signed in as {page.person.email}.
      </p>
      <input type="hidden" name="request" value={page.request} />
      <div class="row">
        <button type="submit" name="answer" value="allow" class="main">
          Allow
        </button>
        <button type="submit" name="answer" value="deny">
          Cancel
        </button>
      </div>
    </form>,
    200,
    to,
  );
}

/** An agent works for one organization, so that nothing of another can end up there. */
export function WorksFor({
  organizations,
  businessOnly = false,
}: {
  businessOnly?: boolean;
  organizations: { id: string; name: string }[];
}) {
  if (!organizations.length) return null;
  return (
    <fieldset>
      <legend>It works for</legend>
      {organizations.map(({ id, name }, index) => (
        <label class="choice">
          <input type="radio" name="organization" value={id} checked={index === 0} />
          <span>{name}</span>
        </label>
      ))}
      {!businessOnly && (
        <label class="choice">
          <input type="radio" name="organization" value="" />
          <span>
            Only me
            <small>
              What is yours alone, and what people outside your organizations shared with you.
            </small>
          </span>
        </label>
      )}
    </fieldset>
  );
}

interface Choice {
  id: string;
  name: string;
  products: (Project & { personal: boolean })[];
}
export function Products({ choices }: { choices: Choice[] }) {
  if (!choices.length) return <p>No products available. Ask your organization for access.</p>;
  return (
    <fieldset>
      <legend>It works for</legend>
      {choices.length > 1 && <input type="hidden" name="grouped" value="yes" />}
      {choices.map(({ id, name, products }, index) => (
        <div class="kit-choice">
          <label class="choice">
            <input type="radio" name="organization" value={id} checked={index === 0} />
            <span>{name}</span>
          </label>
          <Targets products={products} suffix={choices.length > 1 ? `.${id}` : ""} />
        </div>
      ))}
      <p>Connecting again replaces this app’s earlier organization and choices.</p>
    </fieldset>
  );
}
function Targets({ products, suffix }: { products: Choice["products"]; suffix: string }) {
  return (
    <fieldset>
      <legend>Products this app may use in the selected organization</legend>
      {products.map((product) => (
        <label class="choice">
          <input
            type="checkbox"
            name={`product${suffix}`}
            value={product.id}
            checked={!product.personal}
          />
          <span>
            {product.name}
            {product.personal && <small>Personal. Requires separate permission.</small>}
          </span>
        </label>
      ))}
      {products.some((p) => !p.personal) && (
        <label class="choice">
          <input type="checkbox" name={`allProducts${suffix}`} value="yes" checked />
          <span>
            Allow all current and future work products
            <small>Personal products still require separate permission.</small>
          </span>
        </label>
      )}
      <p>Organization permissions and sharing still apply. Reconnect to change your choices.</p>
    </fieldset>
  );
}
