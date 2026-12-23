# The Orchestrator with its panel. Built by deploy/compose.yaml from the root.
FROM node:24-bookworm AS build
ARG BUN_VERSION=1.4.5
RUN npm install --global "bun@${BUN_VERSION}"
WORKDIR /factory
COPY . .
RUN bun install --frozen-lockfile && bun run web:build
# GET /health answers with this commit.
ARG FACTORY_COMMIT=
RUN if [ -n "$FACTORY_COMMIT" ]; then printf '{"commit":"%s"}' "$FACTORY_COMMIT" > release.json; fi

# This variant already has the Git that integration uses.
FROM node:24-bookworm
COPY --from=build /usr/local/lib/node_modules/bun /usr/local/lib/node_modules/bun
RUN ln -s ../lib/node_modules/bun/bin/bun.exe /usr/local/bin/bun
COPY --from=build /factory /factory
WORKDIR /factory
ENV HOME=/tmp
CMD ["bun", "--no-env-file", "apps/orchestrator/src/index.ts"]
