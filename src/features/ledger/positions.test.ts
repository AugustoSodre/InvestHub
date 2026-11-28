import { describe, expect, it } from "vitest";
import { Decimal } from "@/shared/decimal";
import {
  combinePositions,
  computePosition,
  OversoldError,
  type PositionEvent,
} from "./positions";

const event =
  (type: "BUY" | "SELL") =>
  (quantity: string, unitPrice: string, fees = "0"): PositionEvent => ({
    type,
    status: "CONFIRMED",
    quantity: new Decimal(quantity),
    unitPrice: new Decimal(unitPrice),
    fees: new Decimal(fees),
  });
const buy = event("BUY");
const sell = event("SELL");

/** Decimals as plain strings, so a failure shows the exact digits. */
function plain(position: ReturnType<typeof computePosition>) {
  return {
    quantity: position.quantity.toFixed(),
    totalCost: position.totalCost.toFixed(),
    averagePrice: position.averagePrice?.toFixed() ?? null,
  };
}

describe("computePosition", () => {
  it("is empty with no events", () => {
    expect(plain(computePosition([]))).toEqual({
      quantity: "0",
      totalCost: "0",
      averagePrice: null,
    });
  });

  it("adds fees to the cost of a buy (B3 preço médio)", () => {
    expect(plain(computePosition([buy("100", "30.00", "5.00")]))).toEqual({
      quantity: "100",
      totalCost: "3005",
      averagePrice: "30.05",
    });
  });

  it("weights the average price by quantity across buys", () => {
    const position = computePosition([buy("100", "30.00", "5.00"), buy("50", "36.00", "4.90")]);

    expect(plain(position)).toEqual({
      quantity: "150",
      totalCost: "4809.9",
      averagePrice: "32.066",
    });
  });

  it("keeps the average price unrounded", () => {
    const position = computePosition([buy("3", "10", "0")]);
    const third = computePosition([buy("3", "10", "1")]);

    expect(position.averagePrice?.toFixed()).toBe("10");
    // 31 / 3 at decimal.js precision, not rounded to cents.
    expect(third.averagePrice?.toFixed()).toBe("10.33333333333333333333333333333333333333");
  });

  it("keeps crypto-sized quantities exact", () => {
    const position = computePosition([buy("0.00012345", "350000", "0"), buy("0.00000001", "1")]);

    expect(position.quantity.toFixed()).toBe("0.00012346");
    expect(position.totalCost.toFixed()).toBe("43.20750001");
  });

  it("ignores pending events: they are not part of the ledger until confirmed", () => {
    const pending: PositionEvent = { ...buy("10", "20"), status: "PENDING" };

    expect(plain(computePosition([buy("100", "30.00", "5.00"), pending]))).toEqual({
      quantity: "100",
      totalCost: "3005",
      averagePrice: "30.05",
    });
  });

  it("refuses event types it cannot apply yet instead of showing a wrong position", () => {
    const dividend: PositionEvent = { ...buy("10", "40"), type: "DIVIDEND" };

    expect(() => computePosition([buy("100", "30"), dividend])).toThrow(/DIVIDEND/);
  });
});

describe("computePosition: sells", () => {
  // S03's two buys: 150 PETR4 at an average of 32.066.
  const s03 = () => [buy("100", "30.00", "5.00"), buy("50", "36.00", "4.90")];

  it("has no realized P&L before any sell", () => {
    expect(computePosition(s03()).realizedPnl.toFixed()).toBe("0");
  });

  it("realizes 50 × 40.00 − 3.00 − 50 × 32.066 = 393.70 and keeps the average price", () => {
    const position = computePosition([...s03(), sell("50", "40.00", "3.00")]);

    expect(plain(position)).toEqual({
      quantity: "100",
      // 4809.9 − 50 × 32.066: the sold units leave at the average cost.
      totalCost: "3206.6",
      averagePrice: "32.066",
    });
    expect(position.realizedPnl.toFixed()).toBe("393.7");
  });

  it("realizes a loss as a negative amount", () => {
    const position = computePosition([buy("10", "50"), sell("4", "45", "1")]);

    // 4 × 45 − 1 − 4 × 50
    expect(position.realizedPnl.toFixed()).toBe("-21");
    expect(position.averagePrice?.toFixed()).toBe("50");
  });

  it("keeps an unrounded average price exactly as it was", () => {
    const before = computePosition([buy("3", "10", "1")]);
    const after = computePosition([buy("3", "10", "1"), sell("1", "12")]);

    expect(after.averagePrice?.toFixed()).toBe(before.averagePrice?.toFixed());
    expect(after.quantity.toFixed()).toBe("2");
  });

  it("accumulates realized P&L across sells", () => {
    const position = computePosition([
      ...s03(),
      sell("50", "40.00", "3.00"),
      sell("50", "30.00", "0"),
    ]);

    // 393.70 + (50 × 30.00 − 50 × 32.066 = −103.30)
    expect(position.realizedPnl.toFixed()).toBe("290.4");
    expect(position.quantity.toFixed()).toBe("50");
  });

  it("closes the position on a full sell: nothing held, no cost, no average", () => {
    const position = computePosition([...s03(), sell("150", "40.00", "3.00")]);

    expect(plain(position)).toEqual({ quantity: "0", totalCost: "0", averagePrice: null });
    // 150 × 40.00 − 3.00 − 4809.90
    expect(position.realizedPnl.toFixed()).toBe("1187.1");
  });

  it("starts a fresh average price with a buy after a full sell, keeping realized P&L", () => {
    const position = computePosition([
      ...s03(),
      sell("150", "40.00", "3.00"),
      buy("10", "20.00", "1.00"),
    ]);

    expect(plain(position)).toEqual({ quantity: "10", totalCost: "201", averagePrice: "20.1" });
    expect(position.realizedPnl.toFixed()).toBe("1187.1");
  });

  it("refuses to sell more than is held: the ledger would be inconsistent", () => {
    expect(() => computePosition([buy("100", "30"), sell("101", "40")])).toThrow(OversoldError);
    expect(() => computePosition([sell("1", "40")])).toThrow(OversoldError);
  });

  it("ignores a pending sell", () => {
    const pending: PositionEvent = { ...sell("50", "40"), status: "PENDING" };

    expect(computePosition([...s03(), pending]).quantity.toFixed()).toBe("150");
  });
});

describe("combinePositions", () => {
  it("sums quantities and costs and divides cost by quantity", () => {
    const xp = computePosition([buy("100", "30.00", "5.00")]);
    const rico = computePosition([buy("50", "36.00", "4.90")]);

    expect(plain(combinePositions([xp, rico]))).toEqual({
      quantity: "150",
      totalCost: "4809.9",
      averagePrice: "32.066",
    });
  });

  it("sums realized P&L across accounts, closed ones included", () => {
    const xp = computePosition([buy("10", "50"), sell("10", "60")]);
    const rico = computePosition([buy("10", "50"), sell("5", "40")]);

    const combined = combinePositions([xp, rico]);

    // XP: +100, Rico: −50. Only Rico's 5 units are still held.
    expect(combined.realizedPnl.toFixed()).toBe("50");
    expect(plain(combined)).toEqual({ quantity: "5", totalCost: "250", averagePrice: "50" });
  });

  it("is empty with nothing to combine", () => {
    expect(plain(combinePositions([]))).toEqual({
      quantity: "0",
      totalCost: "0",
      averagePrice: null,
    });
  });
});
