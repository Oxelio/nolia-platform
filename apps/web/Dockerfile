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

# Serve browser API calls through the same origin as the Web image.
ARG VITE_API_BASE_URL=/v1
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}

RUN pnpm --filter web run build

FROM nginx:1.31.3-alpine3.24-slim AS production

RUN addgroup -S nginx-user && adduser -S nginx-user -G nginx-user

COPY --from=build /app/apps/web/dist /usr/share/nginx/html

COPY apps/web/nginx.conf /etc/nginx/nginx.conf

RUN mkdir -p /var/cache/nginx /tmp /etc/nginx/tls.d \
    && chown -R nginx-user:nginx-user \
    /usr/share/nginx/html \
    /var/cache/nginx \
    /etc/nginx \
    /tmp

USER nginx-user

# Mount an optional TLS listener configuration in /etc/nginx/tls.d/ read-only.
EXPOSE 8080 8443

CMD ["nginx", "-g", "daemon off;"]
