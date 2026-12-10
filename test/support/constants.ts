/** Test-only Stripe-style webhook secret, shared by vitest.config.ts and the tests. Not real. */
export const STRIPE_TEST_SECRET = ["whsec", "dGVzdC1vbmx5LXN0cmlwZS1zdHlsZS1zZWNyZXQtMTIz"].join(
  "_",
);
