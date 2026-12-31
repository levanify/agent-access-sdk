/** What agents used, and credits to buy. */
import { decimals, packKey } from "../../currency.ts";
import type { OrganizationOpened, UsageLine, UsageReport } from "../../directory/types.ts";
import type { Pack } from "../../ports.ts";
import { Act, amount, insideOf, show, Table, type Visit, When } from "./shared.tsx";

/** Where a form that buys something leads. */
const CHECKOUT = new URL("https://checkout.stripe.com");
function Lines({ title, rows }: { title: string; rows: UsageLine[] }) {
  const most = Math.max(...rows.map((row) => row.credits), 0);
  return (
    <Table head={[title, "", { number: "Times" }, { number: "Credits" }]}>
      {rows.map((row) => (
        <tr>
          <th scope="row">{row.name}</th>
          <td>
            <div class="bar">
              <svg viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
                <rect width={most ? (row.credits / most) * 100 : 0} height="1" />
              </svg>
            </div>
          </td>
          <td class="number">{row.times}</td>
          <td class="number">{amount(row.credits)}</td>
        </tr>
      ))}
    </Table>
  );
}

const money = ({ price, currency }: Pack) => {
  const digits = decimals(currency) ?? 2;
  return new Intl.NumberFormat("en", {
    ...{ style: "currency", currency },
    ...{ minimumFractionDigits: digits, maximumFractionDigits: digits },
  }).format(price / 10 ** digits);
};

export function usagePage(
  visit: Visit,
  page: {
    organization: OrganizationOpened;
    report: UsageReport;
    /** Empty when there is nothing to buy for this person. */
    packs: Pack[];
  },
) {
  const { organization, report, packs } = page;
  const admin = organization.role === "admin";
  return show(visit, {
    ...(packs.length > 0 && { formsLeadTo: CHECKOUT }),
    title: "Usage",
    place: "usage",
    inside: insideOf(organization),
    children: (
      <>
        <p>
          {admin ? "Everybody" : "You"} used <strong>{amount(report.total)}</strong> credits since
          the start of the month.
          {organization.credits !== null && ` ${amount(organization.credits)} are left.`}
        </p>
        {packs.length > 0 && (
          <section aria-labelledby="buy">
            <h2 id="buy">Buy credits</h2>
            <p>
              You pay on a page of Stripe. Your organization can use them as soon as it is paid.
            </p>
            <div class="row">
              {packs.map((pack) => (
                <Act action="buy" values={{ pack: packKey(pack) }}>
                  {amount(pack.credits)} for {money(pack)}
                </Act>
              ))}
            </div>
          </section>
        )}
        {report.byProject.length > 0 && <Lines title="Project" rows={report.byProject} />}
        {admin && report.byPerson.length > 0 && <Lines title="Person" rows={report.byPerson} />}
        <section aria-labelledby="latest">
          <h2 id="latest">Latest</h2>
          {report.recent.length > 0 ? (
            <Table head={["When", "Who", "What", { number: "Credits" }]}>
              {report.recent.map((row) => (
                <tr>
                  <td>
                    <When at={row.at} exact />
                  </td>
                  <td>{row.person}</td>
                  <td>
                    {row.what}
                    <small>{row.project}</small>
                  </td>
                  <td class="number">
                    {amount(row.credits)}
                    {row.open && <small>reserved</small>}
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <p class="empty">Nothing yet. Work that agents do appears here.</p>
          )}
        </section>
      </>
    ),
  });
}
