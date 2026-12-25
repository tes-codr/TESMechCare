# MachineCare images for a server (M2-13, architecture 9). Built from the repository root by
# docker-compose.prod.yml; one shared build stage and three targets:
#   api    the API and the worker (dist/main.js, dist/worker.js), production dependencies only
#   tools  one-off commands: migrations as mc_owner and the staging demo command (T5)
#   proxy  Caddy with the built web app and deploy/caddy/Caddyfile
# Secrets are never in an image: .dockerignore keeps .env out, and the containers read the
# secrets files when they start (app-entrypoint.sh).
FROM node:24.14.0-alpine3.22 AS build
WORKDIR /repo
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# su-exec: the entrypoint reads the secrets as root, then runs the app as an ordinary user.
RUN apk add --no-cache su-exec && corepack enable
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm --filter @machinecare/api build \
 && pnpm --filter @machinecare/web build \
 && pnpm --filter @machinecare/api deploy --prod --legacy /out \
 && cp -r apps/api/dist /out/dist \
 && mkdir -p /out/src && cp -r apps/api/src/generated /out/src/generated
COPY deploy/app-entrypoint.sh /usr/local/bin/app-entrypoint.sh
RUN chmod 0755 /usr/local/bin/app-entrypoint.sh

FROM build AS tools
WORKDIR /repo/apps/api
ENTRYPOINT ["/usr/local/bin/app-entrypoint.sh"]
# Prisma directly: pnpm (corepack) would try to download itself, and this network has no way out.
CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]

FROM node:24.14.0-alpine3.22 AS api
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache su-exec && addgroup -S machinecare && adduser -S machinecare -G machinecare
COPY --from=build /out /app
COPY --from=build /usr/local/bin/app-entrypoint.sh /usr/local/bin/app-entrypoint.sh
EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/app-entrypoint.sh"]
CMD ["node", "dist/main.js"]

FROM caddy:2.10.2-alpine AS proxy
COPY deploy/caddy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv/web
