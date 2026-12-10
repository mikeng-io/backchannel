# Toolchain for every project command (install, typecheck, lint, test, dev, deploy).
# The host needs only Docker; see AGENTS.md → Commands.
#
# Bun installs packages and runs package.json scripts. Node.js is also required: wrangler (and
# with it the Vitest workerd pool) refuses to run on the Bun runtime. Both share Debian trixie,
# so the copied Node binary links against the same glibc (plus libatomic1, libstdc++6 below).
FROM node:26.15.0-trixie-slim AS node

FROM oven/bun:1.4.5

COPY --from=node /usr/local/bin/node /usr/local/bin/node

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git libatomic1 libstdc++6 \
  && rm -rf /var/lib/apt/lists/*

# The repo is bind-mounted and owned by the host user (a different uid in CI); without this, git
# refuses to read it ("dubious ownership") and release versioning cannot see the tags.
RUN git config --system --add safe.directory /app

WORKDIR /app
