import { expect, it } from "vitest";
import { japanCalendarYear } from "./calendar-year";

it("switches the year at midnight in Japan", () => {
  expect(japanCalendarYear(new Date("2026-12-31T14:59:59Z"))).toBe(2026);
  expect(japanCalendarYear(new Date("2026-12-31T15:00:00Z"))).toBe(2027);
});
