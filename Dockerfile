# By digest, so the same commit always builds on the same base. For security fixes, take the new digest
# of node:26-alpine from https://hub.docker.com/_/node/tags now and then.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS base

FROM base AS build
WORKDIR /app
COPY package.json .
RUN npm install --global "$(node -p 'require("./package.json").packageManager')"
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
