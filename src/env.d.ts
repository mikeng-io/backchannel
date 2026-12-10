// Secrets are not visible to `wrangler types`, so they are declared here.
declare namespace Cloudflare {
  interface Env {
    SETUP_CODE?: string;
    /** Set to "1" (as a secret) to let the setup code re-claim an already claimed instance. */
    RESET_OWNER?: string;
  }
}
