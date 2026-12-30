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
