import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { outbound } from "./test/support/outbound.ts";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          SETUP_CODE: "test-setup-code-0123456789",
        },
        // Tests never reach the network: outbound requests go to test/support/outbound.ts.
        outboundService: outbound,
      },
    })),
  ],
  // The shadcn/ui components import each other through the "@/" path in tsconfig.json.
  resolve: { tsconfigPaths: true },
  test: { setupFiles: ["./test/setup.ts"] },
});
