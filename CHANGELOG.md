# v0.5.1 · Written with Effect

**This version repairs a security fault. If people sign in to your server with passwords, update it now.** The other
big change is inside: the server, the command and the client are written anew with Effect. Addresses, cookies, tokens,
settings and what is stored stay as they were, and you can go back in the same way, but then the fault is back too.

There was no release 0.5.0. **If a product has a client with that number, replace it with this one:** it does not have the repair.

## Security: access that outlasted the proof of an address

**Whom it concerns:** servers of every version from 0.1.0 to 0.4.0 where people have passwords. Not those where people sign in only with Google or a company account.

**What was wrong:** somebody who holds an invitation link for the address of another person can make the account for it. When that person proves that the address is theirs, every way to act as that person ends for the other one. What was being given to them in just that moment could stay: a key or a connection for an agent, a token with which an app works again once the person connects the same app, a session here, or a session at a product. On Postgres they could also keep the proof from succeeding for as long as they sent very many requests. The person then saw "Something broke", and a sign-in link that they had opened was used up all the same. 0.4.0 does this too. Now the proof comes through, and a link counts as used only when the new password is saved.

**What to do:**

1. Make a backup and update this server. This closes it here, and ends such a session at a product within two minutes.
2. Then update `@agent-access/client` in every product. Such a session then ends at once. Products with an older client go on working meanwhile. If several copies of the server use one Postgres, update all of them: an older one can still get in the way of a proof.
3. The update does not take away what somebody has kept already. **Only for people whose account somebody else may have used before its address was proved:** ask them to choose *Account > Sign out everywhere*, and to remove **every** agent on the page *Agents*, also those that they know. Then they connect anew what they need. Nobody else has to do this.
4. If somebody else may have been admin of an organization with such an account before the address was proved, look at *People* and *Activity* of that organization. Remove the accounts and the open invitations that nobody knows, also those that such an account sent. Proving the address does not do that, in this version either.

**What people notice:** whoever signs in to a product within a minute after they signed out everywhere or got their account back is sent to sign in once more, a minute or two later. That takes no click. An app that renews its access just while it is removed, or while the account is taken back, has to be connected again.

## For programs and products

For programs that use `@agent-access/cli`: **install `effect` too, exactly `4.2.3`.** Nothing that you call has changed. The command `agent-access` needs nothing.

For products that use `@agent-access/client`:

- **Install `effect` too, exactly `4.2.3`: `pnpm add -E effect@4.2.3`.** Every entry needs it except `./share-element`, which a page still loads without anything else. Nothing that you call has changed.
- New for programs on Effect: `@agent-access/client/effect` has the same as services and layers, with the caller, the doors for agents and pages, sharing, credits and settings from `Config`. `@agent-access/client/effect/testing` has the made-up people for tests. [How to use it](docs/connect.md#with-effect).
- A question that changes nothing is asked a second time after 200 ms when Agent Access is gone for a moment and no earlier answer is left. Reserving and settling credits and inviting somebody are never repeated.
- An answer without the fields that every version has counts as no answer: the product gets the error `upstream`. Until now it went on with what was there. **A test of yours that answers in place of Agent Access has to give a whole identity.** Fields and words that the client does not know still pass.
- `access.fetch()` gives its answer when all of it has arrived, and all of it has to arrive within ten seconds. If not, it fails with the `AccessError` `upstream`. Until now it gave the answer as soon as its start was there, and reading the rest failed after the same ten seconds with a `TimeoutError`.

## Also repaired, and wrong in the versions before as well

- **Signing out** said that it had worked also when the database failed and the session went on. Now the page says that the session may still be valid, the browser forgets it all the same, and the server goes on trying to end it for half a minute.
- **An organization could lose its last admin** when the operator removed one admin from the server while the other one left. The operator steps in then, as promised.
- **Removing an app** said that it had worked also when the same app was allowed anew in that moment and stayed. Removing a group, or somebody from a group, twice at once was listed twice.
- **A new password** and the end of all sessions are saved together. If the second failed before, the password was new and the old sessions went on.

# v0.4.0 · Products for everybody, and Postgres behind a pooler

Make a backup, then update. The database gets one new column when the server starts, and nothing else has to be done.

- You can give a product to every new organization, so that a public service does not wait for you: `agent-access standard tables --scopes read,write`. With `--existing` it also goes to the organizations that are there. The page **Projects** and `POST /v1/operator/standard` do the same. [How it works](docs/self-hosting.md#products-for-everybody).
- `DATABASE_POOL` sets the most connections to Postgres. **It is 5 if you do not set it. Until now it was always 10.**
- `DATABASE_URL` can be the address of a pooler such as PgBouncer in transaction mode. Until now it refused the connection. The login only has to own its database.
- When a project is connected twice at the same moment, the second is told that its address is taken. Until now it got an error of the server.
- The server does not print an `OWNER_KEY` any more that you set yourself, because what it prints ends up in log files. It still prints one that it made. **If you ran it on your own computer with `OWNER_KEY` set, the key is in its old logs.** Delete them, or set a new key.
- `ensureProject` also finds a product by its handle, so one that moved is changed and not refused.

# v0.3.0 · One place for products, permits and what agents did

**Upgrade in this order: Agent Access, then Agent Kit, then the products.** Copy the database first. Agents that go
through Agent Kit get nothing there until you permit the products again. [The steps](docs/self-hosting.md#from-02-to-03).

- The page **Products** says which products an organization uses through Agent Kit, and what agents may do in them. The setting `KIT_POLICY` is gone.
- The page **Agent actions** lists what agents did: who, in which product, which tool and how it ended. It has no text that somebody wrote. Of personal products it says only that something was done, also about what was done before a product became personal.
- A program can follow that list with `POST /v1/operator/actions`.
- A permit ends with the person, organization or product that it was for.
- An MCP address or a handle that Agent Kit cannot use is refused when a product is registered. What is registered already stays.
- The server stops in time when somebody has sent only half of a request.
- The library and the command are attached to each release.
- The server needs Node 26. The licence is Apache-2.0.

For products that use `@agent-access/client`:

- `people.record()` reports what an agent did, and never makes it wait. Before a server stops, wait for `people.recorded()`. It takes five seconds at most, and nothing goes on after it.
- An item keeps an owner who is still in the organization.
- `put` and `remove` of a shared item get `check`. Call it in the transaction of the change, so that two owners cannot remove each other at once, and nobody shares who was removed at that moment. Without it they work as before.
- People of a host app can be in many groups: about 180 with the token in the address, and about 500 when the app posts it to `/access/enter`. With more, a page says so.
