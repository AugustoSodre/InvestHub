import { describe, expect, it } from "vitest";
import { Decimal } from "@/shared/decimal";
import { valuePosition } from "./market-value";

function plain(valuation: ReturnType<typeof valuePosition>) {
  return {
    marketValue: valuation.marketValue.toFixed(),
    unrealizedPnl: valuation.unrealizedPnl.toFixed(),
    unrealizedPnlPercent: valuation.unrealizedPnlPercent?.toFixed() ?? null,
  };
}

describe("valuePosition", () => {
  it("values 100 PETR4 at an average of 32.066 with a close of 38.00", () => {
    // 100 × 32.066 = 3206.60 total cost.
    const position = { quantity: new Decimal("100"), totalCost: new Decimal("3206.6") };

    const valuation = valuePosition(position, new Decimal("38.00"));

    expect(plain(valuation)).toEqual({
      marketValue: "3800",
      unrealizedPnl: "593.4",
      // 593.40 / 3206.60 at 40 significant digits; the UI rounds it to +18,51%.
      unrealizedPnlPercent: "18.5055822366369363188423875756252728747",
    });
    expect(valuation.unrealizedPnlPercent?.toDecimalPlaces(2).toFixed()).toBe("18.51");
  });

  it("reports a loss as negative", () => {
    const position = { quantity: new Decimal("10"), totalCost: new Decimal("400") };

    const valuation = valuePosition(position, new Decimal("30"));

    expect(plain(valuation)).toEqual({
      marketValue: "300",
      unrealizedPnl: "-100",
      unrealizedPnlPercent: "-25",
    });
  });

  it("keeps crypto-sized quantities exact", () => {
    const position = { quantity: new Decimal("0.00012345"), totalCost: new Decimal("43.2075") };

    const valuation = valuePosition(position, new Decimal("400000"));

    expect(valuation.marketValue.toFixed()).toBe("49.38");
    expect(valuation.unrealizedPnl.toFixed()).toBe("6.1725");
  });

  it("has no percentage when nothing was paid", () => {
    const position = { quantity: new Decimal("5"), totalCost: new Decimal("0") };

    const valuation = valuePosition(position, new Decimal("10"));

    expect(valuation.unrealizedPnlPercent).toBeNull();
    expect(valuation.unrealizedPnl.toFixed()).toBe("50");
  });
});
