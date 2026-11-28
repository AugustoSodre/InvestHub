import { describe, expect, it } from "vitest";
import { previousWeekday, todayIn } from "./dates";

describe("todayIn", () => {
  it("gives the calendar day in the time zone as YYYY-MM-DD", () => {
    expect(todayIn("America/Sao_Paulo", new Date("2026-01-10T15:00:00Z"))).toBe("2026-01-10");
  });

  it("is still the previous day in São Paulo late in the evening, when UTC has moved on", () => {
    // 22:30 in São Paulo (UTC-3) is 01:30 UTC the next day.
    expect(todayIn("America/Sao_Paulo", new Date("2026-01-11T01:30:00Z"))).toBe("2026-01-10");
  });
});

describe("previousWeekday", () => {
  it("is the day before on Tuesday to Saturday", () => {
    expect(previousWeekday("2026-11-25")).toBe("2026-11-24"); // Wed → Tue
    expect(previousWeekday("2026-11-24")).toBe("2026-11-23"); // Tue → Mon
    expect(previousWeekday("2026-11-28")).toBe("2026-11-27"); // Sat → Fri
  });

  it("skips back to Friday from Sunday and Monday", () => {
    expect(previousWeekday("2026-11-29")).toBe("2026-11-27"); // Sun → Fri
    expect(previousWeekday("2026-11-30")).toBe("2026-11-27"); // Mon → Fri
  });

  it("crosses month and year boundaries", () => {
    expect(previousWeekday("2026-03-01")).toBe("2026-02-27"); // Sun → Fri
    expect(previousWeekday("2027-01-01")).toBe("2026-12-31"); // Fri → Thu
  });
});
