# Connect a product

What your product has to do, in the order that is easiest. [`examples/notes`](../examples/notes) is all
of it in one small app.

## Install the client

It is not on npm yet. Take `agent-access-client-<version>.tgz` from the
[latest release](https://github.com/levanify/agent-access-sdk/releases/latest), and put the file into yours:

```bash
pnpm add ./vendor/agent-access-client-0.5.1.tgz
pnpm add --save-exact effect@4.2.3
```

Commit the file, so that your CI and your container find it too. It is plain JavaScript with types, and
runs in Node and Workers. The only thing that it needs is `effect`, in exactly this version. The share dialog for
browsers needs nothing.

A program that sets up Agent Access itself also takes `agent-access-cli-<version>.tgz`, for `ensureProject`,
`ensurePermits` and the command. It needs the client, so say in `pnpm.overrides` that `@agent-access/client` is the file
above.

## 1. Register it

In this repository, with the address of your Agent Access:

```bash
pnpm agent-access connect --server https://access.example.com
```

It asks for the owner key, and for the name and address of your product. Or say it all at once:

```bash
pnpm agent-access connect --server https://access.example.com \
  --name Boards --url https://boards.example.com --scopes read,write --out boards.env
```

| | |
| --- | --- |
| `--url` | `https://boards.example.com` |
| `--callback` | Where people come back to after signing in. Otherwise the address with `/access/callback` |
| `--agents` | Where agents reach it. Otherwise the address with `/mcp`. `none` if they cannot use it |

It gives you `AGENT_ACCESS_URL`, `AGENT_ACCESS_ID` and `AGENT_ACCESS_SECRET` once. Give them to your server.
The secret lets its holder ask about any person, so it never goes to a browser.

Nothing in your code changes with these settings. See [Without Agent Access](#without-agent-access).

## 2. Sign people in

```ts
// One for the whole process: it remembers who people are.
const people = readPeople(process.env, {
  project: "boards", // Part of the names of cookies.
  origin: "https://boards.example.com",
  resource: "https://boards.example.com/mcp",
  scopes: ["read", "write"], // What agents can be allowed to do.
});

async function handle(request: Request): Promise<Response> {
  const answer = await people.handle(request); // /access/signin, /access/callback, /access/signout
  if (answer) return answer;
  const who = await people.who(request);
  if (!who) return people.ask(request); // To sign in, and back to this page.
  // ...
}
```

`who` holds the person, the organizations they are in, and their **principals**: a list of texts that
says everything that lets them in. Ask for it on every request and do not keep it: it is remembered for a
minute, and that is how fast a removal reaches you.

Do not send `Referrer-Policy: no-referrer` with your pages. Browsers then hide where a form was sent from, so
signing out is refused. `same-origin` tells other sites just as little.

A product that already signs people in with OpenID Connect needs none of this. Set Agent Access as its
provider, with the id and secret above.

## 3. Store who may open what

Keep one table next to your items, and never look inside a principal.

```sql
CREATE TABLE shares (
  board TEXT NOT NULL, principal TEXT NOT NULL, role TEXT NOT NULL,
  PRIMARY KEY (board, principal)
);
```

- **Create**: `` `member:${organization}:${person}` `` as `owner`. An item belongs to an organization, so
  it stays with it when its owner leaves.
- **List**: `WHERE principal IN (…)` with `who.principals`.
- **Open**: `await people.roleOf({ organization, shares }, who)`. Use this and not a comparison of your
  own: it also knows whether the organization still allows public items. `who` may be `null`.

Inside a transaction, where you cannot wait for an answer, use `roleFrom`. Ask first and read the shares in
it:

```ts
const rules = await people.rules(organization);
db.transaction(() => {
  const role = roleFrom(shares(id), who, rules);
  // ...
});
```

Answer the same way for an item that is not there and one that is not shared.

### Connections that stay open

A live stream or a WebSocket was allowed when it opened, and a removal does not close it. Check it again
while it is open, every ten seconds or so: `people.who(request)` with the request that opened it, then
`roleOf` with the shares as they are now. Close it when either gives `null` or fails, and when the role
no longer allows what the stream shows.

This is cheap. Who somebody is comes from memory, and Agent Access is asked once a minute for each person,
however many streams they have open in one process. Checking only once a minute would work too, but a
removal could then take two minutes to arrive.

## 4. Let people share

Add the button to your page. It is a web component, so it works in React and without any framework.

```ts
import "@agent-access/client/share-element";
```

```html
<agent-share src="/boards/1/sharing"></agent-share>
```

And answer it:

```ts
const { board, role } = await open(id, who);
return answerSharing(people, request, who, {
  name: board.title,
  url: `https://boards.example.com/b/${id}`, // Where somebody lands who is invited to it.
  organization: board.organization,
  roles: role === "owner" ? ["viewer", "editor", "owner"] : [], // What this person may give.
  list: () => shares(id),
  put: (share, check) =>
    transaction(() => {
      check(shares(id)); // Throws when it would leave nobody who owns it.
      saveShare(id, share);
    }),
  remove: (principal, check) =>
    transaction(() => {
      check(shares(id));
      deleteShare(id, principal);
    }),
});
```

`answerSharing` checks that the request comes from your page, that whoever is added belongs to the
organization or is allowed from outside, and that an owner remains who is still in the organization. Somebody from outside the
organization changes nothing and does not see who else has access, whatever `roles` says. Two owners can
remove each other at the same moment. That is why `put` and `remove` get `check`: call it with the shares as they are
now, in the same transaction as the change. A store that does not call it still works, but can lose its last two owners so, and somebody who
is removed at that moment can still share.

Somebody from outside gets an email if Agent Access has a mail server. The dialog shows the link either
way, and says whether it still has to be sent.

Two more settings, for what is more than one page:

- `warning: "They can read all 3,587 documents in it."` is shown before somebody new gets in, and they get
  in only after a yes.
- `publicly: false` takes "Everyone on the internet" out of the dialog and refuses it. Remove such shares
  yourself if there are any from before.

## 5. Let agents in

```ts
const agent = await people.agent(request);
if (agent instanceof Response) return agent; // Sends the agent to sign in.
```

`people.handle` also answers `/.well-known/oauth-protected-resource/mcp`, where agents learn how to. Show
people what `people.connecting(who)` gives: the address, and the page or the key they need.

`agent.principals` holds only what its person allowed: one organization, or their own things. Use it like
a person's. Check `agent.scopes` before you change anything.

**An address for each workspace** needs no more registration: with `/mcp` registered, agents can also be
given `/mcp/<workspace>`. Send those requests through `people.agent` too, then check with `roleOf` that the
person may open that workspace, and answer 404 if not. A token is good for every address below the
registered one. One app can use several of them, as long as its person gives the same answer each time:
connecting it for another organization ends the connection before, because an app has one per product.

A token or key belongs to the product and not to one path. If you also have a plain HTTP API, call
`people.agent(request)` there too. Agents find out how to sign in from the MCP
address, so whoever uses only the HTTP API is best off with a key. Each call asks Agent Access, so that a
connection that was removed ends at once.

## 6. Take credits

Reserve before the work, settle after it.

```ts
const reference = crypto.randomUUID(); // Store it with the work before you start.

const held = await people.credits?.reserve({
  organization, person: who.person.id,
  reference, // The same one again gets the same reservation while it is open.
  what: "Claude Opus 5.6",
  credits: 20, // The most it is likely to cost.
  minutes: 30, // After this the credits are free again, if you never settle.
});
// ... do the work ...
if (held) await people.credits?.settle({ id: held.id, credits: 12.4 });
```

`people.credits` is `null` where work costs nothing. `reserve` fails with `no_credits` or `over_limit`, and the message can be shown to people. `conflict` means
that too much happened at once: try again.

- **Nobody is signed in**, such as for work every night: send `person: null`. It comes off the
  organization's balance and nobody's monthly limit, and admins see it as "In the background". Use the
  person whenever one asked for the work.
- **The reference is yours**, made before the work. An id that the work itself returns comes too late.
- **The work failed or was stopped**: settle with what it cost until then. Settle with 0 only when nothing
  ran.
- **You do not know what it cost**, because a process died or a model reported nothing: that is not 0.
  Decide what your product charges then, such as what was reserved.
- **Trying again**: the same reference holds credits anew when the work ran out of time or was settled with
  0. After it was paid you get `already_paid`: show the result you have, or start over with a new reference.
- **You do not know whether `settle` arrived**: send it again. The same reservation is charged once.
- **You never settle**: nothing is charged, and the credits are free again after `minutes`.
- Agent Access knows no prices. Turning tokens into credits, for every model that took part, is yours.

## Whom one can mention

Principals say what lets people in, and not who they are. To list the people who can open something, such as
for mentions or to assign a task, ask who is behind its shares:

```ts
const found = await people.call("members", { principals: shares.map((share) => share.principal) });
```

Each has up to 1,000 people, and `more` says that there are others. `everyone` has none. Somebody who left is
not in it, so keep the name with whatever they wrote.

## Working in other projects

An assistant is of use when it can edit the person's boards and sites, and not only its own. `people.passes`
gives your project a way into another one, as an agent of a person who allowed it. It is `null` without Agent
Access.

```ts
const others = await people.passes.reachable(by.person.id); // names, MCP addresses, and what is allowed
people.passes.page(resource, returnTo); // send the browser here to allow one
const pass = await people.passes.get(by.person.id, resource); // before each request; null when not allowed
```

Send `pass.token` as `Authorization: Bearer` to that MCP address. It lasts ten minutes, so ask for it when a
request is sent and do not store it. The person sees your project under "Agents" and can remove it there, which
ends its passes at once. The other project needs no change: your project is one more agent to it.

## Without Agent Access

On Cloudflare Workers, also give `readPeople` the `waitUntil` of `cloudflare:workers`. Requests share the questions that they ask Agent Access, and a Worker would drop one with the request that began it.

`readPeople` gives one of three kinds of `People`, and your product does not have to know which:

| Settings | Who comes in |
| --- | --- |
| `AGENT_ACCESS_URL`, `AGENT_ACCESS_ID`, `AGENT_ACCESS_SECRET` | Everybody whom Agent Access lets in |
| `OWNER_KEY` | One person, who types it once a month. Agents get a key of their own that is made from it |
| `HOST_APP_SECRET`, `HOST_APP_URL` | The people of the app that your product is part of |

With an owner key there is one person, `me`, in one organization, `home`. Items get the same kind of
principals as everywhere, so listing, opening and sharing are the same code. The only thing left to share with
is the internet, where your product allows it.

**An app of your own** says who somebody is in a short signed message, a JSON Web Token (HS256). Its server
makes one with `signHostPerson(secret, origin, person)`, and sends the browser to
`/access/enter?token=…&return=/b/1`, or sends it with every request as `Authorization: Bearer`. It is good for
at most an hour, and that is how long somebody stays whom the app removed. `HOST_APP_URL` is the page of the
app that makes a new one. Any library for tokens can do it: `sub`, `name`, `aud` (your product's address),
`iat`, `exp`, and if there are any `email`, `organizations: [{ id, name, role, groups }]` and, in a message
for an agent, `agent: { id, name, scopes, organization }`.

Node servers take 16 KB for the address and all headers of a request. With groups whose ids have 36 characters, that is
about 180 groups in the address. For more, let the page of your app post a form with `token` and `return` to
`/access/enter`: that works for 500. A page says so when there are too many. A message in `Authorization` has the same limit, so name only the groups that can matter there.

These kinds answer who somebody is and what they belong to. What that person may open is decided in one
place, in your product. That is why another kind is a small thing to add: implement `People`, and run it
through `packages/client/test/people.test.ts`.

## With Effect

A program on [Effect](https://effect.website) takes the same from `@agent-access/client/effect`. The steps on this
page stay the same.

```ts
import { Caller, enterAgent, enterPerson, layer, People } from "@agent-access/client/effect";

// AGENT_ACCESS_…, HOST_APP_… or OWNER_KEY, read with Config. When it closes, it sends what agents did.
const PeopleLive = layer({ project: "boards", origin, resource: `${origin}/mcp`, scopes: ["read", "write"] });

const read = Effect.gen(function* () {
  const { organization, person, principals, scopes, agent } = yield* Caller; // `agent` is null for a person.
});

// For an agent. It fails with `Respond`, which has the answer that makes the agent sign in.
const entered = yield* enterAgent(request);
yield* Effect.provideContext(read, entered.services);
yield* entered.record({ action: "read_board", outcome: "ok" });

// For a page, in this organization or in none.
const byPerson = yield* enterPerson(request, organization);
```

Expected failures are `AccessRefused`, `AccessUnreachable` and `NotSignedIn`. Each has a `status`, a `code` and a
`message` that says what to do next. In a test, `pretendPeople` of `@agent-access/client/effect/testing` has a `layer`
with made-up people, and `calledBy(person, organization)` for one action.

## Test it

`@agent-access/client/testing` stands in for Agent Access, in memory:

```ts
import { pretendPeople } from "@agent-access/client/testing";

const people = pretendPeople({ origin, resource, scopes: ["read", "write"] });
const acme = people.organization("Acme");
const mia = people.person("Mia", acme);
await app(new Request(url, { headers: { cookie: mia.cookie } }));
people.leave(mia.id, acme); // From now on nothing of Acme may open.
```

Test at least that somebody who left loses access, also on a connection that is open, and that an agent
cannot do more than its person allowed.

## If you have accounts already

Keep your own ids for people, so that history goes on pointing at the right person, and store the id from
Agent Access next to them. **Never match by email address**: if you did not confirm it, whoever typed it
first would be given somebody else's account.

Let people link the two themselves. Somebody signed in with their old account signs in with Agent Access
in the same browser, sees both names, and confirms. Take both from the two sessions and not from the form,
accept each old account and each new one only once, and check in the transaction that neither is taken.
Then replace their old shares with `member:` principals of the organization that the item now belongs to.
Whoever is not in that organization has to be invited to the item.

Agent Access has no part in this and no import. If nobody depends on the old accounts yet, starting again
is simpler.

## Errors

Expected failures are an `AccessError` with a `code`, a `status` for HTTP and a `message` for people.
`upstream` means that Agent Access cannot be reached. Who people are is then remembered for up to ten
minutes, and everything else fails.

## Agent Kit

A product that is connected here also works in Agent Kit, once the operator permits it for an organization
([how](self-hosting.md#agent-kit)) or gives it to [every new one](self-hosting.md#products-for-everybody). The token that comes from there is checked by the same `people.agent(request)`.
`agent.kit.personal` says that the person allowed what is only theirs.

Report each tool call that the product ran, however it ended. The admins of the organization see it:

```ts
people.record(agent, { action: "edit_board", outcome: "ok", item: board.id, trace: traceOf(request), ms });
```

It returns at once, sends in the background, tries again when Agent Access is away, and never fails the call. Never put
a title or anything else that somebody wrote in it: `item` is an id. Before a server stops, wait for `people.recorded()`,
which tries again to send what is still waiting. It takes five seconds at most, and then gives up. Docker kills a server
ten seconds after it asked it to stop, so give the requests that are running three seconds at most before that, and close
their connections then (`server.closeAllConnections()`).

`members` takes an `offset` that starts at 0. While `more` is true, go on by the number of people returned. An older
server ignores it, so stop when a page repeats.

`AGENT_ACCESS_AUDIT=1` on the Node server writes one line of JSON for each request of a project: the project, operation,
status, time and trace. It has no credentials, input or answer.
