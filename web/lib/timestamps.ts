import type { Event } from "./store";

// Backend events carry `time.time()` (Unix seconds) as `ts`, but JS `Date`
// interprets bare numbers as milliseconds. Normalize to an ISO-8601 string so
// a 2026 Unix timestamp doesn't collapse to 1970. ISO strings pass through;
// non-finite numbers yield undefined rather than a RangeError from Date.
export function normalizeEventTimestamp(value: Event["ts"]): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const ms = value < 1e12 ? value * 1000 : value;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

// Historical SQLite rows store UTC without an offset (both SQL and ISO formats).
export function parseServerDate(value: string): Date {
  const localFormat = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/;
  return new Date(localFormat.test(value) ? value.replace(" ", "T") + "Z" : value);
}
