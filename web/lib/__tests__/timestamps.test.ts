import { describe, expect, it } from "vitest";
import { normalizeEventTimestamp } from "../timestamps";

describe("normalizeEventTimestamp", () => {
  it("treats sub-1e12 numbers as Unix seconds and multiplies by 1000", () => {
    // 2026-08-11T00:00:00Z in Unix seconds.
    const sec = 1786406400;
    expect(normalizeEventTimestamp(sec)).toBe("2026-08-11T00:00:00.000Z");
  });

  it("treats >= 1e12 numbers as milliseconds (no shift)", () => {
    const ms = 1786406400000;
    expect(normalizeEventTimestamp(ms)).toBe("2026-08-11T00:00:00.000Z");
  });

  it("passes ISO strings through unchanged", () => {
    expect(normalizeEventTimestamp("2026-08-11T00:00:00Z")).toBe("2026-08-11T00:00:00Z");
  });

  it("returns undefined for non-finite and non-numeric input", () => {
    expect(normalizeEventTimestamp(Number.NaN)).toBeUndefined();
    expect(normalizeEventTimestamp(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(normalizeEventTimestamp(undefined)).toBeUndefined();
    expect(normalizeEventTimestamp(null as unknown as number)).toBeUndefined();
  });
});
