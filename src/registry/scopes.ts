// Kept apart from bots.ts (which imports zod) so the consent page's browser bundle can use it.
export const SCOPES = ["read", "post", "mention", "invite", "admin:threads"] as const;
export type Scope = (typeof SCOPES)[number];
