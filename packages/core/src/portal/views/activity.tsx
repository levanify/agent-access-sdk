/** What was changed in an organization, and by whom. */
import type { ActivityEntry, OrganizationOpened } from "../../directory/types.ts";
import { amount, insideOf, show, Table, type Visit, When } from "./shared.tsx";

function sentence({ action, detail }: ActivityEntry): string {
  switch (action) {
    case "organization.created":
      return "Created the organization";
    case "organization.renamed":
      return `Renamed it to ${detail.name}`;
    case "rules.changed":
      return `Set sharing: outside ${detail.shareOutside ? "on" : "off"}, public ${detail.sharePublicly ? "on" : "off"}`;
    case "limit.changed":
      return detail.credits === null
        ? "Removed the limit for each person"
        : `Limited each person to ${amount(detail.credits)} credits a month`;
    case "member.joined":
      return `${detail.name} joined as ${detail.role}`;
    case "member.removed":
      return `${detail.name} left or was removed`;
    case "member.role":
      return `Made ${detail.name} ${detail.role === "admin" ? "an admin" : "a member"}`;
    case "group.created":
      return `Created the group ${detail.group}`;
    case "group.removed":
      return `Deleted the group ${detail.group}`;
    case "group.joined":
      return `Added ${detail.name} to ${detail.group}`;
    case "group.left":
      return `Took ${detail.name} out of ${detail.group}`;
    case "invitation.created":
      return `Invited ${detail.email} ${detail.role ? `as ${detail.role}` : `to ${detail.about}`}`;
    case "invitation.accepted":
      return `${detail.email} accepted the invitation to ${detail.about}`;
    case "invitation.removed":
      return `Removed the invitation of ${detail.email}`;
    case "credits.added":
      return `Added ${amount(detail.credits)} credits: ${detail.note}`;
    case "product.permitted":
      return `Let ${detail.who} use ${detail.product} through Agent Kit: ${detail.scopes.join(", ")}`;
    case "product.ended":
      return `Ended ${detail.product} through Agent Kit for ${detail.who}`;
    case "agent.connected":
      return `Connected ${detail.agent} to ${detail.project}`;
    case "agent.removed":
      return `Removed ${detail.agent} from ${detail.project}`;
  }
}

export const activityPage = (
  visit: Visit,
  {
    organization,
    entries,
  }: {
    organization: OrganizationOpened;
    entries: ActivityEntry[];
  },
) =>
  show(visit, {
    title: "Activity",
    place: "activity",
    inside: insideOf(organization),
    children: (
      <Table head={["When", "Who", "What"]}>
        {entries.map((entry) => (
          <tr>
            <td>
              <When at={entry.at} exact />
            </td>
            <td>{entry.by ?? "This server"}</td>
            <td>{sentence(entry)}</td>
          </tr>
        ))}
      </Table>
    ),
  });
