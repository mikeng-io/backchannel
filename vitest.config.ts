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
        // Tests never reach the network. The release check sees a fixed "latest" of v9.9.9; webhook
        // deliveries go to hooks.test.
        outboundService: (request: Request) => {
          if (request.url === "https://github.com/mikeng-io/backchannel/releases/latest") {
            return new Response(null, {
              status: 302,
              headers: { location: "https://github.com/mikeng-io/backchannel/releases/tag/v9.9.9" },
            });
          }
          // Webhook receivers: /ok accepts only signed JSON posts, /fail always fails.
          if (request.url === "https://hooks.test/ok") {
            const signed =
              request.method === "POST" &&
              request.headers.get("content-type") === "application/json" &&
              request.headers.get("webhook-id")?.startsWith("msg_") &&
              /^\d+$/.test(request.headers.get("webhook-timestamp") ?? "") &&
              request.headers.get("webhook-signature")?.startsWith("v1,");
            return new Response(null, { status: signed ? 204 : 400 });
          }
          if (request.url === "https://hooks.test/fail") return new Response(null, { status: 500 });
          return new Response(`unexpected outbound request: ${request.url}`, { status: 502 });
        },
      },
    })),
  ],
  test: { setupFiles: ["./test/setup.ts"] },
});
