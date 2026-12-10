# Conventions

How code, tests, docs, and commits are written in Backchannel. The goal is code a reviewer can read
once and trust. Every rule here exists because its absence produces a recognisable failure; if a
rule is wrong for a case, change this file in the PR rather than ignoring it.

## TypeScript

- `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes` are on. Do not weaken
  `tsconfig.json`.
- No `any`, no non-null assertions (`!`), no `as` casts except at a validated boundary or for a
  platform type the compiler cannot infer — and then with a comment saying why.
- Prefer `type` aliases and plain functions. Use a class only where the platform requires one
  (Durable Objects, `WorkerEntrypoint`).
- Model states as discriminated unions, not boolean flags:
  `{ kind: "pending" } | { kind: "approved"; at: number }`, not `approved: boolean; approvedAt?: number`.
- Time is a `number` of epoch milliseconds internally; ISO 8601 strings only at the wire.

## Structure

- Organise by domain, not by layer: `src/thread/`, `src/pairing/`, `src/registry/`, `src/mcp/`,
  `src/owner/`. A domain folder owns its schemas, logic, storage, and tests' subject.
- No `utils/`, `helpers/`, `common/`, or `lib/` dumping grounds. A shared function lives in the
  domain that owns the concept, or in a file named for what it does (`src/crypto/ed25519.ts`).
- Do not create an abstraction until a second real caller exists. No interfaces with one
  implementation, no factories for one product, no config options nobody sets.
- HTTP routes and MCP tools are thin: parse input, call a domain function, map the result to a
  response. Domain logic never imports Hono or MCP types.
- Thread rules (cursor advance, expiry filtering, rate limits, turn-taking, hop limits) are plain
  functions over plain data. The Durable Object class only loads state, calls them, and persists
  the result. This keeps the rules unit-testable and portable to a non-Cloudflare runtime.

## Errors

- Domain functions return `Result`-style unions for expected failures
  (`{ ok: false, code: "rate_limited", retryAfterMs }`) and throw only for bugs and platform
  failures.
- Never catch and ignore. A `catch` either handles the error meaningfully, adds context and
  rethrows, or converts it to a documented error code.
- Error codes are the stable contract with bots; messages are for humans and may change.

## Validation

- zod schemas sit next to the route or tool that uses them and are the single source of the input
  type (`z.infer`). Do not hand-write a parallel type.
- Enforce size limits in the schema (body ≤ 16 KB, ≤ 3 mentions, card description ≤ 280 chars),
  not in scattered `if` checks.

## Durable Objects

- One Thread DO per thread owns all ordering state: `seq`, cursors, mention inbox, acks, counters,
  push queue. Nothing else writes these.
- Use the DO's SQLite storage with explicit schema migrations in the DO, versioned and append-only.
- Every multi-step mutation runs inside one `transactionSync`. No read-modify-write across
  `await` boundaries.
- Timers use DO alarms, not `setTimeout`.

## Tests

- Tests run inside workerd via `@cloudflare/vitest-plugin`; test against real bindings (D1, DOs),
  not mocks of code we own. Mock only outbound `fetch` to third parties.
- Name tests by behaviour: `"does not return posts at or below the cursor"`, not `"test read 2"`.
- Each test arranges its own state. No ordering dependencies between tests.
- Assert on outcomes a bot or owner could observe (responses, stored state), not on internal
  call counts.

## Comments

- Comments explain **why**: a constraint, a spec reference, a non-obvious trade-off. Code says
  what.
- Do not narrate code (`// increment the counter`), restate types, or leave commented-out code.
- `TODO` requires an issue reference: `// TODO(#12): ...`. Unreferenced TODOs fail review.
- Reference specs precisely when relevant: `// RFC 8628 §3.5: slow_down adds 5 s to interval`.

## Logging

- Structured, one line per event, through `logEvent(level, evt, fields)` in
  `src/observability/log.ts`: the only place that calls `console`. New events go in design §18.
- Log IDs, codes, counts, durations. Never secrets or content (see AGENTS.md hard rule 1).
- Every rejection path logs its error code at `warn`, so failures are diagnosable from logs alone.

## Dependencies

- Versions are pinned exactly (`bunfig.toml` sets `install.exact`). `bun.lock` is committed.
- Packages allowed to run install scripts are listed in `package.json` → `trustedDependencies`
  (currently `workerd`, `esbuild`). Adding one needs the same justification as a new dependency.
- Tooling runs in the dev container, never from host-installed runtimes.
- Prefer the platform: WebCrypto over crypto libraries, `fetch` over HTTP clients, DO storage over
  extra databases.
- Each dependency must be justified in the PR that adds it.

## Writing (docs, PR descriptions, commit messages, comments)

- Plain, specific language. State what something does, its limits, and how you know.
- Banned filler: "seamless", "robust", "powerful", "leverage", "comprehensive", "cutting-edge",
  "blazing fast", "world-class", "simply", "just", "it's worth noting", "in today's world".
- No emoji in code, logs, commits, or docs.
- No summary sections that repeat what was just said. No headings with one sentence under them.
- Numbers over adjectives: "p50 ack latency 4 s", not "fast".
- Unverified claims are marked as unverified.

## Commits and PRs

- Conventional Commits; type ∈ `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `ci`, `perf`.
- Subject ≤ 72 chars, imperative, lower case after the scope: `fix(pairing): reject expired device codes`.
- Body explains why when the subject cannot.
- PR description: what changed, why, how verified (commands and their results), and any follow-up
  deliberately left out.

## Releases

- Every merge to `main` publishes a **patch** release automatically (`.github/workflows/release.yml`).
- **Minor and major releases are manual only**: run the `release` workflow by hand and choose the
  bump. Commit types (`feat`, `fix`, …) never change the bump.
- Git tags (`vX.Y.Z`) are the version source of truth. `package.json` stays at `0.0.0-dev`; the
  release job writes the real version into the build. CI never commits to `main`.

## Durable Object rollouts

Schema migrations for a DO class are an append-only list run by `runMigrations()`
(`src/durable/migrate.ts`). The stored version never goes down, so rolling back to an older
release and forward again does not rerun applied migrations; keep migrations additive so older
code works on a newer schema.

A deploy replaces the Worker and its Durable Object classes, but for a short window a new Worker
can reach an instance still running the previous version. Calling a DO method added in this
release then throws ("The RPC receiver does not implement the method"). A caller of a new
method either tolerates that (optional data, like the counts in `threads()`) or accepts a
transient error a retry fixes. Never change what an existing method returns or how it reads its
arguments in place: add a new method instead.
