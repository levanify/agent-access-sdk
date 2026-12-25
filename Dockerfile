# By digest, so the same commit always builds on the same base. For security fixes, take the new digest
# of node:24-alpine from https://hub.docker.com/_/node/tags now and then.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS base

FROM base AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter agent-access-sdk --filter "@agent-access/node..." --filter "@agent-access/cli..." \
 && pnpm --filter @agent-access/node --filter @agent-access/cli build

FROM base
ENV NODE_ENV=production \
    DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/targets/node/dist/main.js main.mjs
# To connect products: docker exec -it <container> agent-access connect
COPY --from=build --chmod=755 /app/packages/cli/dist/main.js agent-access.mjs
RUN ln -s /app/agent-access.mjs /usr/local/bin/agent-access
# Only this folder is written to, and only with SQLite. The rest can be read-only.
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=3s --start-period=30s --start-interval=1s \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-8788}/healthz" || exit 1
CMD ["node", "main.mjs"]
