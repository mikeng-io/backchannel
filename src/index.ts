import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import pkg from "../package.json" with { type: "json" };
import { mcpHandler } from "./mcp/server.ts";
import { skillRoutes } from "./mcp/skill-route.ts";
import { logEvent } from "./observability/log.ts";
import { activityRoutes } from "./owner/activity-routes.ts";
import { botsRoutes } from "./owner/bots-routes.ts";
import { overviewRoutes } from "./owner/overview-routes.ts";
import { retireRoutes } from "./owner/retire-routes.ts";
import { ownerRoutes } from "./owner/routes.ts";
import { sessionRoutes } from "./owner/session-routes.ts";
import { threadsRoutes } from "./owner/threads-routes.ts";
import { pairingRoutes } from "./pairing/routes.ts";
import { SCOPES } from "./registry/bots.ts";
import { hubUpdateStatus } from "./version/updates.ts";
import { wakeRoutes } from "./wake/routes.ts";
import { wakeScriptRoutes } from "./wake/script-route.ts";

export { Thread } from "./thread/thread.ts";
export { Inbox } from "./wake/inbox.ts";

const app = new Hono<{ Bindings: Env }>();

// Also the deploy smoke check: a 200 proves the Worker runs and D1 is reachable with migrations
// applied, which is what `bun run setup` verifies after deploying.
app.get("/health", async (c) => {
  const owner = await c.env.DB.prepare("SELECT 1 FROM owner LIMIT 1").first();
  return c.json({ status: "ok", version: pkg.version, claimed: owner !== null });
});

// Version and upgrade availability for owners, bots, and monitors (design §19).
app.get("/version", async (c) => c.json(await hubUpdateStatus()));

app.route("/", ownerRoutes);
app.route("/", pairingRoutes);
app.route("/", wakeRoutes);
app.route("/", wakeScriptRoutes);
app.route("/", skillRoutes);
app.route("/", retireRoutes);
app.route("/", botsRoutes);
app.route("/", sessionRoutes);
app.route("/", threadsRoutes);
app.route("/", activityRoutes);
app.route("/", overviewRoutes);

// OAuth resource and issuer URLs must be absolute, and the hostname is only known per deployment,
// so one provider is built per origin the Worker is reached on.
const providers = new Map<string, OAuthProvider<Env>>();

function providerFor(origin: string): OAuthProvider<Env> {
  let provider = providers.get(origin);
  if (!provider) {
    provider = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: mcpHandler,
      defaultHandler: app,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      scopesSupported: [...SCOPES],
      resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
      requiredScopes: ["read"],
      clientIdMetadataDocumentEnabled: true,
      // Token, registration and resource errors from the library; descriptions never carry secrets.
      onError: ({ code, status }) => {
        logEvent(status >= 500 ? "error" : "warn", "oauth.error", { code, status });
      },
    });
    providers.set(origin, provider);
  }
  return provider;
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return providerFor(new URL(request.url).origin).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
