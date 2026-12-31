/** What signing in answers: a response, or a page that waits to be drawn. */
import type {
  Account,
  AgentScope,
  Choice,
  Invitation,
  OrganizationSummary,
  Project,
} from "../directory/types.ts";

/** A sign-in provider to continue with. */
export interface Button {
  label: string;
  href: string;
}
interface Problem {
  text: string;
  status: number;
}

/** What each page needs. */
export interface Pages {
  signIn: {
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
    problem?: Problem | undefined;
  };
  forgot: { problem?: Problem };
  link: { email: string; problem?: string };
  invitation: {
    invitation: Invitation;
    person: Account | null;
    providers: Button[];
    /** Whoever holds the link may make the account here. */
    create: boolean;
    signIn: string;
    problem?: string | undefined;
  };
  consent: {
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
  };
  message: { status: number; title: string; message: string; cookies: string[] };
}
export type PageName = keyof Pages;

export interface Page<Name extends PageName> {
  readonly name: Name;
  readonly given: Pages[Name];
}
export type Reply = Response | { [Name in PageName]: Page<Name> }[PageName];

export const page = <Name extends PageName>(name: Name, given: Pages[Name]): Page<Name> => ({
  name,
  given,
});
export const message = (status: number, title: string, text: string, cookies: string[] = []) =>
  page("message", { status, title, message: text, cookies });
