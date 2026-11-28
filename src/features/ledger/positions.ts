// Position math: the single place a position is derived from ledger events.
// Pure (no database), so the ledger queries, the worker and later slices
// (import, splits, snapshots, TWR) all reuse it.
import { Decimal } from "@/shared/decimal";
import type { LedgerEventStatus, LedgerEventType } from "@/shared/db/enums";

/** The fields of a ledger event that move a position. */
export type PositionEvent = {
  type: LedgerEventType;
  status: LedgerEventStatus;
  quantity: Decimal;
  unitPrice: Decimal;
  fees: Decimal;
};

/**
 * A derived holding, in the asset's own currency. `totalCost` is the cost of
 * the units still held, fees included. `averagePrice` (preço médio) is
 * `totalCost / quantity`, unrounded; null when nothing is held.
 * `realizedPnl` adds up every sell's proceeds minus fees minus the average
 * cost of the units sold; it survives a full sell (a closed position).
 */
export type Position = {
  quantity: Decimal;
  totalCost: Decimal;
  averagePrice: Decimal | null;
  realizedPnl: Decimal;
};

/** A sell for more than was held at that point: the events can't be a real ledger. */
export class OversoldError extends Error {
  constructor(
    readonly held: Decimal,
    readonly sold: Decimal,
  ) {
    super(`Cannot sell ${sold.toFixed()} units when ${held.toFixed()} are held.`);
    this.name = "OversoldError";
  }
}

/**
 * Derives a position from one asset's events in one account, applied in the
 * given order (callers sort by date). Pending events are skipped.
 *
 * - A buy adds its quantity, and its quantity × price plus fees to the cost
 *   (B3 preço médio convention), so the average price moves.
 * - A sell removes its units at the current average price, which stays as it
 *   was (Brazilian convention). Its realized P&L is
 *   quantity × price − fees − quantity × average price.
 * - Selling everything closes the position: cost and average reset, so a later
 *   buy starts a fresh average. Realized P&L carries on.
 *
 * Throws OversoldError when a sell exceeds what is held at that point.
 */
export function computePosition(events: readonly PositionEvent[]): Position {
  let quantity = new Decimal(0);
  let totalCost = new Decimal(0);
  // Carried as state, not recomputed after a sell, so rounding in
  // totalCost ÷ quantity can never nudge it.
  let averagePrice: Decimal | null = null;
  let realizedPnl = new Decimal(0);

  for (const event of events) {
    if (event.status !== "CONFIRMED") continue;
    switch (event.type) {
      case "BUY":
        quantity = quantity.plus(event.quantity);
        totalCost = totalCost.plus(event.quantity.times(event.unitPrice)).plus(event.fees);
        averagePrice = totalCost.dividedBy(quantity);
        break;
      case "SELL": {
        if (averagePrice === null || event.quantity.gt(quantity)) {
          throw new OversoldError(quantity, event.quantity);
        }
        const costOfSold = event.quantity.times(averagePrice);
        realizedPnl = realizedPnl
          .plus(event.quantity.times(event.unitPrice))
          .minus(event.fees)
          .minus(costOfSold);
        quantity = quantity.minus(event.quantity);
        if (quantity.isZero()) {
          totalCost = new Decimal(0);
          averagePrice = null;
        } else {
          totalCost = totalCost.minus(costOfSold);
        }
        break;
      }
      default:
        // Skipping an event would show a wrong position; fail loudly until its slice lands.
        throw new Error(`computePosition cannot apply ${event.type} events yet.`);
    }
  }

  return { quantity, totalCost, averagePrice, realizedPnl };
}

/**
 * Combines one asset's positions across accounts: quantities, costs and
 * realized P&L are summed, and the average price is total cost ÷ total
 * quantity.
 */
export function combinePositions(positions: readonly Position[]): Position {
  let quantity = new Decimal(0);
  let totalCost = new Decimal(0);
  let realizedPnl = new Decimal(0);
  for (const p of positions) {
    quantity = quantity.plus(p.quantity);
    totalCost = totalCost.plus(p.totalCost);
    realizedPnl = realizedPnl.plus(p.realizedPnl);
  }
  return {
    quantity,
    totalCost,
    averagePrice: quantity.isZero() ? null : totalCost.dividedBy(quantity),
    realizedPnl,
  };
}
