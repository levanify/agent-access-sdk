/** What the directory knows, as everybody else gets it. */
import type {
  Credits,
  OrganizationRole,
  Person,
  ProjectKind,
  Rules,
  Scope,
} from "@agent-access/client";

/** Someone using the portal. */
export interface Account extends Person {
  /** Runs this server. */
  operator: boolean;
  signedOutAt: string | null;
}

export interface Organization {
  id: string;
  name: string;
  rules: Rules;
  /** Null: work is never refused for lack of credits. */
  credits: number | null;
  /** Most that one member may use in a month. Null for no limit. */
  memberLimit: number | null;
}

/** With what somebody may do in it. */
export interface OrganizationOpened extends Organization {
  role: OrganizationRole;
}

export interface OrganizationSummary extends OrganizationOpened {
  people: number;
}

export interface Member {
  id: string;
  name: string;
  email: string;
  confirmed: boolean;
  role: OrganizationRole;
  joinedAt: string;
}

export interface Group {
  id: string;
  name: string;
  people: number;
}

export interface Invitation {
  id: string;
  organization: string;
  organizationName: string;
  invitedBy: string;
  email: string;
  /** Null when it is for a single item, which makes nobody a member. */
  role: OrganizationRole | null;
  /** Name of the item. Empty when it is for the organization. */
  about: string;
  returnTo: string;
  byOperator: boolean;
}

export interface InvitationListed {
  id: string;
  email: string;
  role: OrganizationRole | null;
  about: string;
  invitedBy: string | null;
  acceptedAt: string | null;
  expired: boolean;
}

export interface Project {
  id: string;
  name: string;
  url: string;
  /** Address of its MCP server. Null when agents cannot use it. */
  resource: string | null;
  scopes: Scope[];
  kind: ProjectKind;
  /** What the names of its tools begin with in Kit. */
  handle: string | null;
  /** What each new organization may do with it in Kit. Null when new ones do not get it. */
  standard: Scope[] | null;
}

export interface Product extends Project {
  handle: string;
  resource: string;
  personal: boolean;
}

export interface Connection {
  id: string;
  kind: "consent" | "key";
  name: string;
  project: string;
  /** Null for the person's own things. */
  organization: string | null;
  scopes: Scope[];
  lastUsedAt: string | null;
  products: string[];
}

export interface UsageLine {
  name: string;
  credits: Credits;
  times: number;
}

export interface UsageReport {
  total: Credits;
  byPerson: UsageLine[];
  byProject: UsageLine[];
  recent: {
    at: string;
    person: string;
    project: string;
    what: string;
    credits: Credits;
    open: boolean;
  }[];
}

/** Names are written down as they were, because the person or group may be gone when it is read. */
export interface ActivityDetails {
  "organization.created": Record<never, never>;
  "organization.renamed": { name: string };
  "rules.changed": Rules;
  "limit.changed": { credits: number | null };
  "member.joined": { name: string; role: OrganizationRole };
  "member.removed": { name: string };
  "member.role": { name: string; role: OrganizationRole };
  "group.created": { group: string };
  "group.removed": { group: string };
  "group.joined": { group: string; name: string };
  "group.left": { group: string; name: string };
  "invitation.created": { email: string; about: string; role: OrganizationRole | null };
  "invitation.accepted": { email: string; about: string };
  "invitation.removed": { email: string; about: string };
  "credits.added": { credits: number; note: string };
  "product.permitted": { product: string; who: string; scopes: Scope[] };
  "product.ended": { product: string; who: string };
  "agent.connected": { agent: string; project: string };
  "agent.removed": { agent: string; project: string };
}

export type Action = keyof ActivityDetails;

export type ActivityEntry = {
  [A in Action]: { action: A; detail: ActivityDetails[A]; at: string; by: string | null };
}[Action];

/** The products of one organization that somebody can let an app use. */
export interface Choice {
  id: string;
  name: string;
  products: Product[];
}

/** What an app can ask for. */
export const AGENT_SCOPES = ["read", "write", "publish", "offline_access"] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];
