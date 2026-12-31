/** What an organization is, at a glance. */
import type {
  InvitationListed,
  Member,
  OrganizationOpened,
  UsageReport,
} from "../../directory/types.ts";
import { organizationPath } from "./layout.tsx";
import { Act, amount, insideOf, show, type Visit } from "./shared.tsx";

export function overviewPage(
  visit: Visit,
  page: {
    organization: OrganizationOpened;
    people: Member[];
    usage: UsageReport;
    waiting: InvitationListed[];
  },
) {
  const { organization, people, usage, waiting } = page;
  const admin = organization.role === "admin";
  const { credits, memberLimit, rules } = organization;
  const outside = waiting.filter((row) => row.role === null && row.acceptedAt).length;
  return show(visit, {
    title: "Overview",
    heading: organization.name,
    place: "overview",
    inside: insideOf(organization),
    children: (
      <>
        <dl class="figures">
          <div>
            <dt>Credits left</dt>
            <dd>
              {credits === null ? "No limit" : amount(credits)}
              {credits !== null && credits <= 0 && (
                <small class="failed">Agents cannot start new work.</small>
              )}
            </dd>
          </div>
          <div>
            <dt>{admin ? "Used this month" : "You used this month"}</dt>
            <dd>
              {amount(usage.total)}
              {memberLimit !== null && (
                <small>
                  {admin ? "Each person" : "You"} can use {amount(memberLimit)}
                </small>
              )}
            </dd>
          </div>
          <div>
            <dt>People</dt>
            <dd>
              {people.length}
              {outside > 0 && <small>and {outside} from outside</small>}
            </dd>
          </div>
        </dl>
        <section aria-labelledby="sharing">
          <h2 id="sharing">Sharing</h2>
          <p>
            {rules.shareOutside
              ? "Members can invite people from outside to single items."
              : "Members can share only with each other."}{" "}
            {rules.sharePublicly
              ? "They can open an item to everyone on the internet."
              : "Nothing can be opened to everyone on the internet."}{" "}
            {admin && <a href={organizationPath(organization.id, "settings")}>Change this</a>}
          </p>
        </section>
        <section aria-labelledby="leave">
          <h2 id="leave">Leave</h2>
          <p>What was shared with you as a colleague is closed to you.</p>
          <Act
            action="leave"
            look="danger"
            confirm={`Leave ${organization.name}? Only an admin can let you back in.`}
          >
            Leave this organization
          </Act>
        </section>
      </>
    ),
  });
}
