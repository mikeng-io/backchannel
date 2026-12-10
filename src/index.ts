import { Hono } from "hono";
import pkg from "../package.json" with { type: "json" };
import { ownerRoutes } from "./owner/routes.ts";

export { Thread } from "./thread/thread.ts";

const app = new Hono<{ Bindings: Env }>();

// Also the deploy smoke check: a 200 proves the Worker runs and D1 is reachable with migrations
// applied, which is what `npm run setup` verifies after deploying.
app.get("/health", async (c) => {
  const owner = await c.env.DB.prepare("SELECT 1 FROM owner LIMIT 1").first();
  return c.json({ status: "ok", version: pkg.version, claimed: owner !== null });
});

app.route("/", ownerRoutes);

export default app;
