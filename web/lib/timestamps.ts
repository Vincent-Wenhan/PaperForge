import type { Event } from "./store";

// Backend events carry `time.time()` (Unix seconds) as `ts`, but JS `Date`
// interprets bare numbers as milliseconds. Normalize to an ISO-8601 string so
// a 2026 Unix timestamp doesn't collapse to 1970. ISO strings pass through;
// non-finite numbers yield undefined rather than a RangeError from Date.
export function normalizeEventTimestamp(value: Event["ts"]): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const ms = value < 1e12 ? value * 1000 : value;
  const iso = new Date(ms).toISOString();
  return Number.isNaN(Date.parse(iso)) ? undefined : iso;
}
