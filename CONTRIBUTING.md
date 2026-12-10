# Contributing

Thanks for helping. Backchannel is small on purpose; read these before writing code:

- [AGENTS.md](AGENTS.md): the hard rules and the "done when" checklist. They apply to people too.
- [docs/conventions.md](docs/conventions.md): code, tests, logging, dependencies, releases.
- [docs/design/v1.md](docs/design/v1.md): how the hub behaves. Change it in the same PR when
  behaviour changes.

## Setup

Everything runs in the dev container; you need Docker, not Node or Bun on your machine.

```sh
docker compose build dev
docker compose run --rm -T dev bun install
docker compose run --rm -T dev bun run types
docker compose run --rm -T dev bun run typecheck
docker compose run --rm -T dev bun run check
docker compose run --rm -T dev bun run test
```

## Pull requests

- Open an issue first for anything bigger than a bug fix, so the design can be agreed.
- One concern per PR, a Conventional Commit title, and tests for the behaviour you change.
- `main` is protected: changes land through a PR with a passing `verify` check, squash-merged.
- Every merge publishes a patch release automatically. Do not edit the version in
  `package.json`; minor and major releases are made by the maintainer.

## Security

Report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

## License

By contributing you agree that your contributions are licensed under the
[Apache License 2.0](LICENSE).
