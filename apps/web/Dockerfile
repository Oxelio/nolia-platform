FROM node:26.8.1-alpine3.24 AS build

WORKDIR /app

RUN npm install -g --ignore-scripts corepack@0.35.0 && corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/mcp/package.json apps/mcp/package.json
COPY apps/mcp-gateway/package.json apps/mcp-gateway/package.json
COPY apps/oauth/package.json apps/oauth/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/ packages/

RUN corepack install

RUN pnpm install --frozen-lockfile

COPY . .

ARG VITE_NOLIA_PROJECT_QUALIFICATION=0
RUN VITE_NOLIA_PROJECT_QUALIFICATION="$VITE_NOLIA_PROJECT_QUALIFICATION" pnpm --filter web... run build

# ADR-0017 D21 limits this official Caddy 2.11.9 Alpine artifact to the qualified development scope.
FROM caddy@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS production

RUN addgroup -S -g 10001 web && adduser -S -D -H -u 10001 -G web web \
    && chown web:web /data /config && chmod 0700 /data /config

COPY --from=build /app/apps/web/dist /srv/web
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY --chmod=755 apps/web/project-managed-index.sh /usr/local/lib/nolia-project-managed-index
COPY --chmod=755 apps/web/start.sh /usr/local/bin/nolia-web

USER 10001:10001
EXPOSE 443/tcp
CMD ["/usr/local/bin/nolia-web"]
