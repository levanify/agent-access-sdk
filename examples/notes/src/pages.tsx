/** What people see. */
import type { Identity, Role } from "@agent-access/client";
import { type Child, raw } from "@agent-kit/product/html/jsx-runtime";
import type { Note } from "./store.ts";

export const TIDY_CREDITS = 0.5;
const STYLE =
  ":root{color-scheme:light dark}body{max-width:40rem;margin:3rem auto;padding:0 1rem;font:1rem/1.5 system-ui}textarea{width:100%;box-sizing:border-box;margin-top:1rem;font:inherit}";

export const Home = ({ who, notes }: { who: Identity; notes: Note[] }) => (
  <Page title="Notes" who={who}>
    <ul>
      {notes.map((note) => (
        <li>
          <a href={`/notes/${note.id}`}>{note.title}</a>
        </li>
      ))}
    </ul>
    {who.organizations.length > 0 && (
      <form method="post" action="/notes">
        <input name="title" aria-label="Title" placeholder="Title" required />
        <select name="organization" aria-label="Organization">
          {who.organizations.map(({ id, name }) => (
            <option value={id}>{name}</option>
          ))}
        </select>
        <button type="submit">New note</button>
      </form>
    )}
  </Page>
);

export const mayWrite = (role: Role) => role === "editor" || role === "owner";

export const OneNote = ({ note, role, who }: { note: Note; role: Role; who: Identity | null }) => (
  <Page title={note.title} who={who}>
    {who && <agent-share src={`/notes/${note.id}/sharing`} />}
    <form method="post">
      <textarea name="body" rows={8} aria-label="Text" readonly={!mayWrite(role)}>
        {note.body}
      </textarea>
      {mayWrite(role) && (
        <p>
          <button type="submit">Save</button>{" "}
          <button type="submit" formaction={`/notes/${note.id}/tidy`}>
            Tidy up ({TIDY_CREDITS} credits)
          </button>
        </p>
      )}
    </form>
  </Page>
);

export const NotPossible = ({ message }: { message: string }) => (
  <Page title="Not possible" who={null}>
    <p role="alert">{message}</p>
    <a href="/">Your notes</a>
  </Page>
);

function Page({ title, who, children }: { title: string; who: Identity | null; children: Child }) {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        <link rel="icon" href="data:," />
        <style>{raw(STYLE)}</style>
        <script type="module" src="/share.js" />
      </head>
      <body>
        <h1>{title}</h1>
        {children}
        {who && (
          <form method="post" action="/access/signout">
            <p>
              <a href="/">Notes</a> · {who.person.name} <button type="submit">Sign out</button>
            </p>
          </form>
        )}
      </body>
    </html>
  );
}
