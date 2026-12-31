/** The groups of an organization, and who is in them. */
import type { Group, Member, OrganizationOpened } from "../../directory/types.ts";
import { Field } from "./layout.tsx";
import { Act, insideOf, show, Table, type Visit } from "./shared.tsx";

export function groupsPage(
  visit: Visit,
  page: {
    organization: OrganizationOpened;
    all: Group[];
    everybody: Member[];
    /** The people in each of them, by id. */
    within: string[][];
  },
) {
  const { organization, all, everybody, within } = page;
  const admin = organization.role === "admin";
  return show(visit, {
    title: "Groups",
    place: "groups",
    inside: insideOf(organization),
    children: (
      <>
        <p>
          Share with a group, and whoever is in it can open the item, also people who join later.
        </p>
        {admin && (
          <form method="post" class="row">
            <Field label="New group" name="name" maxlength={60} required />
            <button type="submit" name="do" value="create" class={all.length ? "" : "main"}>
              Create
            </button>
          </form>
        )}
        {all.length === 0 && <p class="empty">No groups yet.</p>}
        {all.map((group, index) => {
          const ids = new Set(within[index]);
          const inIt = everybody.filter((member) => ids.has(member.id));
          const others = everybody.filter((member) => !ids.has(member.id));
          return (
            <section aria-labelledby={group.id}>
              <div class="row middle between">
                <h2 id={group.id}>{group.name}</h2>
                {admin && (
                  <Act
                    action="delete"
                    values={{ group: group.id }}
                    look="text"
                    label={`Delete ${group.name}`}
                    confirm={`Delete ${group.name}? Everything shared with this group is closed to the people in it.`}
                  >
                    Delete group
                  </Act>
                )}
              </div>
              {inIt.length > 0 ? (
                <Table head={["Name", ...(admin ? [""] : [])]}>
                  {inIt.map((member) => (
                    <tr>
                      <th scope="row">
                        {member.name}
                        <small>{member.email}</small>
                      </th>
                      {admin && (
                        <td class="do">
                          <Act
                            action="take-out"
                            values={{ group: group.id, person: member.id }}
                            look="text"
                            label={`Take ${member.name} out of ${group.name}`}
                          >
                            Take out
                          </Act>
                        </td>
                      )}
                    </tr>
                  ))}
                </Table>
              ) : (
                <p class="empty">Nobody is in this group yet.</p>
              )}
              {admin && others.length > 0 && (
                <form method="post" class="row">
                  <input type="hidden" name="group" value={group.id} />
                  <div class="field">
                    <label for={`add-${group.id}`}>Add someone</label>
                    <select id={`add-${group.id}`} name="person">
                      {others.map((member) => (
                        <option value={member.id}>
                          {member.name} ({member.email})
                        </option>
                      ))}
                    </select>
                  </div>
                  <button type="submit" name="do" value="put-in">
                    Add
                  </button>
                </form>
              )}
            </section>
          );
        })}
      </>
    ),
  });
}
