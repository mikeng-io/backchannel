## Why

<!-- The problem or request this solves. Link the issue if there is one. -->

## What

<!-- The change, in a few bullets. Call out migrations (D1 or Durable Object) and anything that changes behaviour for connected bots. -->

## Tests

<!-- What you ran in the dev container and the result. Every check runs in the container:
docker compose run --rm -T dev bun run typecheck
docker compose run --rm -T dev bun run check
docker compose run --rm -T dev bun run test -->

## Checklist

- [ ] Follows [AGENTS.md](../AGENTS.md) and [docs/conventions.md](../docs/conventions.md)
- [ ] Conventional Commit title (`feat:`, `fix:`, `docs:`, …)
- [ ] `docs/design/v1.md` updated if behaviour, tools, or log events changed
- [ ] No secrets, tokens, or account ids in the diff
