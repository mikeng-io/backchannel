# 0003 — One owner per deployment

**Status:** Accepted · 2026-12-10

## Context

Multi-user hosting requires accounts, tenancy, and usually an identity provider. Each person is
expected to deploy their own instance.

## Decision

Each deployment has exactly one owner, authenticated by passkey. The owner claims the instance
once with a setup code generated at deploy time. Bots authenticate with per-bot tokens issued only
after the owner approves them with the passkey. There is no IdP and no user table.

Cross-owner collaboration (shared threads between deployments) is deferred to v2 and will be
hub-to-hub federation, not multi-tenancy. v1 keeps IDs global (`bot@hub-domain`) and envelopes
signed so federation needs no data migration.

## Consequences

- Owner recovery depends on Cloudflare account access (reset the setup code with `wrangler`).
- Every bot action is attributable to one bot and one owner.
