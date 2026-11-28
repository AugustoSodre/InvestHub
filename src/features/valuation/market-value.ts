// Market value math: pure, in the asset's own currency. FX (BRL views of USD
// assets) comes in a later slice and converts these results.
import type { Decimal } from "@/shared/decimal";

/** What a position is worth at a price, and how far that is from what it cost. */
export type MarketValuation = {
  /** quantity × close. */
  marketValue: Decimal;
  /** marketValue − totalCost (fees included in the cost). */
  unrealizedPnl: Decimal;
  /** unrealizedPnl ÷ totalCost, in percent points (18.5 means +18.5%). Null when nothing was paid. */
  unrealizedPnlPercent: Decimal | null;
};

/** Values a position at a close price. Unrounded: the UI rounds for display. */
export function valuePosition(
  position: { quantity: Decimal; totalCost: Decimal },
  close: Decimal,
): MarketValuation {
  const marketValue = position.quantity.times(close);
  const unrealizedPnl = marketValue.minus(position.totalCost);
  return {
    marketValue,
    unrealizedPnl,
    unrealizedPnlPercent: position.totalCost.isZero()
      ? null
      : unrealizedPnl.dividedBy(position.totalCost).times(100),
  };
}
