# Image of an IntraCode Sandbox. Build it on the Runner's host:
#
#   docker build -t software-factory-sandbox --build-arg OPENCODE_VERSION=X.Y.Z deploy/sandbox
#
# Add what your project's verification commands need to the `tools` stage.
# The Runner replaces the user, so everything here must be readable by all.
# This variant already has Git, a compiler and the certificates.
FROM node:24-bookworm AS tools
ARG BUN_VERSION=1.4.5
RUN npm install --global "bun@${BUN_VERSION}" \
  && npm cache clean --force
# The Runner mounts the shared package store here; see FACTORY_SANDBOX_STORE.
ENV BUN_INSTALL_CACHE_DIR=/factory/store/bun \
  npm_config_cache=/factory/store/npm

FROM tools
ARG OPENCODE_VERSION
RUN test -n "$OPENCODE_VERSION" \
  && npm install --global "@opencode/cli@${OPENCODE_VERSION}" \
  && npm cache clean --force
