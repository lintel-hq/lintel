# syntax=docker/dockerfile:1
# Lintel production image (ADR0026): the Hono app serves the built web/ SPA and
# the /v1 API from one origin. Stages: web (build the SPA), app (install and
# typecheck the application, then drop dev dependencies), runtime (slim image
# that runs it) and migrate (psql 16 + Python for db/cli.py, used by
# docker-compose.yml to apply db/migrations on an empty database).
#
#   docker build -t lintel .                       # the runtime image
#   docker build --target migrate -t lintel-migrate .
#
# Base images are pinned by digest: Node 22.21.1 (the CI runtime) and the same
# PostgreSQL 16 image CI and db/README.md use.
ARG NODE_IMAGE=node:22.21.1-bookworm-slim@sha256:25b3eb23a00590b7499f2a2ce939322727fcce1b15fdd69754fcd09536a3ae2c
ARG PG16_IMAGE=postgres@sha256:ca0bd484cb98bf4b24eb1010e73fb3fcbd6714d240fbc1a10eea5b7dbecb641d

# ---------------------------------------------------------------- web
FROM ${NODE_IMAGE} AS web
WORKDIR /src
COPY web/package.json web/package-lock.json web/
RUN npm ci --prefix web --ignore-scripts --no-audit --no-fund
COPY contracts/package.json contracts/openapi.yaml contracts/routes.json contracts/
COPY contracts/zod contracts/zod
COPY web web
RUN npm --prefix web run build

# ---------------------------------------------------------------- app
FROM ${NODE_IMAGE} AS app
WORKDIR /src
COPY app/package.json app/package-lock.json app/
RUN npm ci --prefix app --ignore-scripts --no-audit --no-fund
# db/schema.ts and contracts/zod are ES modules ("type": "module" in their package.json).
COPY contracts/package.json contracts/routes.json contracts/
COPY contracts/zod contracts/zod
COPY db/package.json db/schema.ts db/
COPY app app
RUN npm --prefix app run typecheck \
 && npm prune --prefix app --omit=dev --ignore-scripts --no-audit --no-fund \
 && rm -rf app/tests app/vitest.config.ts

# ---------------------------------------------------------------- runtime
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    APP_HOST=0.0.0.0 \
    APP_PORT=3000 \
    APP_WEB_ROOT=/srv/lintel/web/dist \
    EVIDENCE_ROOT=/var/lib/lintel/evidence
WORKDIR /srv/lintel/app
RUN install -d -m 0700 -o node -g node /var/lib/lintel/evidence
COPY --from=app --chown=root:root /src/contracts /srv/lintel/contracts
COPY --from=app --chown=root:root /src/db /srv/lintel/db
COPY --from=app --chown=root:root /src/app /srv/lintel/app
COPY --from=web --chown=root:root /src/web/dist /srv/lintel/web/dist
COPY --chown=root:root --chmod=0755 docker/entrypoint.sh /usr/local/bin/lintel-entrypoint
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.APP_PORT||3000)+'/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["lintel-entrypoint"]
CMD ["node_modules/.bin/tsx", "main.ts"]

# ---------------------------------------------------------------- migrate
FROM ${PG16_IMAGE} AS migrate
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /srv/lintel
COPY db/cli.py db/pg.py db/schema_migrations.json db/
COPY db/migrations db/migrations
COPY db/seeds db/seeds
COPY db/verify db/verify
COPY scripts/verify_migration_checksums.py scripts/
COPY --chmod=0755 docker/migrate.sh /usr/local/bin/lintel-migrate
USER postgres
ENTRYPOINT []
CMD ["lintel-migrate"]
