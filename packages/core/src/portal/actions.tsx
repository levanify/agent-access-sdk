/** What agents did, for the admins of an organization. */

import type { Outcome } from "@agent-access/client";
import { latestActions } from "../directory/actions.ts";
import { administer } from "../directory/organizations.ts";
import { ask } from "../promises.ts";
import { insideOf, type PortalPage, show, Table, When } from "./shared.tsx";

const ENDED: Record<Outcome, string> = {
  ok: "Done",
  refused: "Refused by the product",
  denied: "Not allowed",
  failed: "Failed",
  unconfirmed: "Not confirmed. Check the product",
};

export function actionsPage(id: string): PortalPage {
  return {
    async view(visit) {
      const organization = await ask(visit.ctx, administer(visit.person, id));
      const trouble = visit.url.searchParams.get("show") === "trouble";
      const actions = await ask(visit.ctx, latestActions(id, { trouble }));
      return show(visit, {
        title: "Agent actions",
        place: "actions",
        inside: insideOf(organization),
        children: (
          <>
            <p>
              The latest 100 calls of agents, without what was in them. They are kept for 90 days.{" "}
              {trouble ? (
                <a href={visit.url.pathname}>Show all</a>
              ) : (
                <a href={`${visit.url.pathname}?show=trouble`}>Show only what did not work</a>
              )}
            </p>
            {actions.length > 0 ? (
              <Table head={["When", "Who", "What", "Ended"]}>
                {actions.map((row) => (
                  <tr>
                    <td>
                      <When at={row.at} exact />
                    </td>
                    <td>
                      {row.personName ?? "Removed person"}
                      <small>{row.agent}</small>
                    </td>
                    <td>
                      {row.product}
                      <small>{row.action}</small>
                    </td>
                    <td>
                      <span class={row.outcome === "ok" ? undefined : "failed"}>
                        {ENDED[row.outcome]}
                      </span>
                    </td>
                  </tr>
                ))}
              </Table>
            ) : (
              <p class="empty">Nothing yet. What agents do appears here.</p>
            )}
          </>
        ),
      });
    },
  };
}
