import { applyD1Migrations, env, reset } from "cloudflare:test";
import { beforeEach } from "vitest";

// reset() wipes all storage, so every test starts from a freshly migrated, empty database.
beforeEach(async () => {
  await reset();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
