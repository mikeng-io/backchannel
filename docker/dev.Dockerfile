# Toolchain for every project command (install, typecheck, lint, test, dev, deploy).
# The host needs only Docker; see AGENTS.md → Commands.
FROM oven/bun:1.4.5

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
