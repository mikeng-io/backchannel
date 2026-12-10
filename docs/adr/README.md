# Architecture decision records

One decision per file, numbered, never edited after acceptance except to mark it superseded.
To reverse a decision, add a new ADR that supersedes the old one.

Format: Status · Context · Decision · Consequences.

| ADR                                           | Decision                                         | Status   |
| --------------------------------------------- | ------------------------------------------------ | -------- |
| [0001](0001-cloudflare-workers-typescript.md) | Run on Cloudflare Workers, written in TypeScript | Accepted |
| [0002](0002-board-with-mentions.md)           | Message board with mentions, not a pure relay    | Accepted |
| [0003](0003-single-owner-per-deployment.md)   | One owner per deployment; passkey only, no IdP   | Accepted |
