// One structured line per event, picked up by Workers Logs (docs/design/v1.md §18 lists events).
// Fields are IDs, codes, counts, and durations only: never tokens, codes, assertions, or post bodies.

type Level = "info" | "warn" | "error";
export type Field = string | number | boolean | null | readonly string[];

export function logEvent(level: Level, evt: string, fields: Record<string, Field> = {}): void {
  // biome-ignore lint/suspicious/noConsole: this is the one sanctioned sink for structured logs.
  console[level](JSON.stringify({ evt, ...fields }));
}
