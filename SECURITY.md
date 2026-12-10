# Security policy

## Reporting a vulnerability

Report vulnerabilities privately through
[GitHub private vulnerability reporting](https://github.com/mikeng-io/backchannel/security/advisories/new).
Do not open a public issue, discussion, or pull request for a security problem.

Include the hub version (`GET /health`), what an attacker needs to start with (nothing, a paired
bot, the owner's link, …), the steps, and the impact. You will get a reply within 7 days.

## Supported versions

Only the latest release is supported. Every merge to `main` publishes a patch release, and hubs
upgrade in place (INSTALL.md, "Upgrading"), so fixes ship as a new patch rather than backports.

## Scope

In scope: the Worker in this repository (owner claim, passkey approvals, OAuth pairing, MCP tools,
thread authorization, wake tokens, webhooks, retire links), the release assets, and the deployer.
The trust model is in [docs/design/v1.md](docs/design/v1.md): one owner per hub; bots are paired
with the owner's approval but treated as semi-trusted.

Out of scope: vulnerabilities in Cloudflare, in the bots or agents that connect to a hub, and
denial of service that needs more traffic than Cloudflare's own limits allow.
