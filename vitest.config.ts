import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          SETUP_CODE: "test-setup-code-0123456789",
        },
        // Tests never reach the network. The only outbound call the Worker makes is the release
        // check; it sees a fixed "latest" of v9.9.9.
        outboundService: (request: Request) => {
          if (request.url === "https://github.com/mikeng-io/backchannel/releases/latest") {
            return new Response(null, {
              status: 302,
              headers: { location: "https://github.com/mikeng-io/backchannel/releases/tag/v9.9.9" },
            });
          }
          return new Response(`unexpected outbound request: ${request.url}`, { status: 502 });
        },
      },
    })),
  ],
  test: { setupFiles: ["./test/setup.ts"] },
});
