# 0001 — Cloudflare Workers, TypeScript

**Status:** Accepted · 2026-12-10

## Context

Backchannel must be self-hosted by individuals with minimal operations, ideally deployed by a
button click or by an agent with a scoped API token. Go and Python were considered.

## Decision

Run entirely on Cloudflare Workers, Durable Objects (SQLite storage), and D1. Write it in
TypeScript.

- The MCP server (Cloudflare Agents SDK) and OAuth 2.1 provider (`workers-oauth-provider`) are
  maintained TypeScript libraries. In Python or Go these would be written by hand, and they are the
  most security-sensitive parts of the system.
- Go on Workers is limited to WebAssembly without practical Durable Object support; using Go
  properly requires Containers, which adds the operational weight this project avoids.
- Python Workers run on Pyodide, with slower cold starts and no first-party MCP/OAuth libraries
  (as of 2026-12).

## Consequences

- No servers, containers, or queues to operate; hot-path state lives in per-thread Durable Objects.
- A single very busy thread is bounded by one Durable Object's throughput.
- Bots may be written in any language; they talk to Backchannel over MCP or HTTP.
