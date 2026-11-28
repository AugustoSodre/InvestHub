import { and, asc, eq } from "drizzle-orm";
import type { Database } from "@/shared/db/client";
import type { Currency } from "@/shared/db/enums";
import { accounts, assets, ledgerEvents } from "@/shared/db/schema";
import { toDbNumeric, toDecimal, type Decimal } from "@/shared/decimal";
import {
  combinePositions,
  computePosition,
  OversoldError,
  type Position,
  type PositionEvent,
} from "./positions";
import { parseTradeInput, type TradeFieldErrors } from "./trade-input";

export type LedgerEvent = typeof ledgerEvents.$inferSelect;

type Rejected = { ok: false; fieldErrors: TradeFieldErrors };

export type RecordBuyResult = { ok: true; event: LedgerEvent } | Rejected;

/** `realizedPnl` is this sale's alone, in the asset's currency. */
export type RecordSellResult = { ok: true; event: LedgerEvent; realizedPnl: Decimal } | Rejected;

/** A position with the asset it holds. Amounts are in `asset.currency`. */
export type AssetPosition = Position & {
  asset: { id: string; naturalKey: string; name: string; currency: Currency };
};

export type AccountPositions = {
  account: { id: string; name: string };
  positions: AssetPosition[];
};

export type Positions = {
  /** Each asset still held, once, summed across accounts (realized P&L of every account included). */
  consolidated: AssetPosition[];
  /** Each account with the positions it still holds; accounts holding nothing are left out. */
  byAccount: AccountPositions[];
  /** Encerradas: assets sold off in every account, with quantity 0 and their total realized P&L. */
  closed: AssetPosition[];
};

/**
 * Validates an untrusted buy (e.g. form fields) and records it in the ledger
 * as a confirmed event in the asset's currency. The account must be the
 * user's; the asset must be in the catalog. `today` (YYYY-MM-DD, in the user's
 * time zone) is the latest allowed trade date. Returns field error codes
 * instead of throwing when the input is invalid; nothing is saved then.
 */
export async function recordBuy(
  db: Database,
  userId: string,
  input: unknown,
  { today }: { today: string },
): Promise<RecordBuyResult> {
  const parsed = parseTradeInput(input, { today });
  if (!parsed.ok) return parsed;
  const { accountId, assetId, date, quantity, unitPrice, fees } = parsed.data;

  const found = await findAccountAndAsset(db, userId, accountId, assetId);
  if (!found.ok) return found;

  const event = await insertEvent(db, {
    userId,
    accountId,
    assetId,
    type: "BUY",
    date,
    quantity,
    unitPrice,
    fees,
    currency: found.currency,
  });
  return { ok: true, event };
}

/**
 * Validates an untrusted sell (same fields as a buy) and records it as a
 * confirmed event. On top of the buy's checks, the account must hold the
 * asset at the sale's date ("noPosition" otherwise: no short selling) and at
 * least the quantity sold ("exceedsPosition"). Only that account's events
 * count. A back-dated sale must also leave every later sale covered
 * ("breaksLaterSell"). Returns the sale's realized P&L; the average price of
 * the remaining units does not change (see computePosition).
 */
export async function recordSell(
  db: Database,
  userId: string,
  input: unknown,
  { today }: { today: string },
): Promise<RecordSellResult> {
  const parsed = parseTradeInput(input, { today });
  if (!parsed.ok) return parsed;
  const { accountId, assetId, date, quantity, unitPrice, fees } = parsed.data;

  return db.transaction(async (tx): Promise<RecordSellResult> => {
    // The account row stays locked until commit, so two sales can't both pass
    // the check below against the same units.
    const found = await findAccountAndAsset(tx, userId, accountId, assetId, { lock: true });
    if (!found.ok) return found;

    const events = await accountAssetEvents(tx, userId, accountId, assetId);
    // A new sale goes after the events already on its date, as listPositions orders them.
    const split = events.findIndex((event) => event.date > date);
    const before = split === -1 ? events : events.slice(0, split);
    const after = split === -1 ? [] : events.slice(split);
    const sell: PositionEvent = { type: "SELL", status: "CONFIRMED", quantity, unitPrice, fees };

    const held = computePosition(before);
    if (held.quantity.isZero()) return { ok: false, fieldErrors: { date: "noPosition" } };
    if (quantity.gt(held.quantity)) {
      return { ok: false, fieldErrors: { quantity: "exceedsPosition" } };
    }
    try {
      computePosition([...before, sell, ...after]);
    } catch (error) {
      if (error instanceof OversoldError) {
        return { ok: false, fieldErrors: { quantity: "breaksLaterSell" } };
      }
      throw error;
    }
    const realizedPnl = computePosition([...before, sell]).realizedPnl.minus(held.realizedPnl);

    const event = await insertEvent(tx, {
      userId,
      accountId,
      assetId,
      type: "SELL",
      date,
      quantity,
      unitPrice,
      fees,
      currency: found.currency,
    });
    return { ok: true, event, realizedPnl };
  });
}

/**
 * The user's positions, derived from their ledger events through
 * computePosition: per account (accounts by name), consolidated across
 * accounts, and closed (sold off everywhere), assets by natural key. Pending
 * events don't count.
 */
export async function listPositions(db: Database, userId: string): Promise<Positions> {
  const rows = await db
    .select({
      accountId: accounts.id,
      accountName: accounts.name,
      assetId: assets.id,
      naturalKey: assets.naturalKey,
      assetName: assets.name,
      assetCurrency: assets.currency,
      type: ledgerEvents.type,
      status: ledgerEvents.status,
      quantity: ledgerEvents.quantity,
      unitPrice: ledgerEvents.unitPrice,
      fees: ledgerEvents.fees,
    })
    .from(ledgerEvents)
    .innerJoin(accounts, eq(ledgerEvents.accountId, accounts.id))
    .innerJoin(assets, eq(ledgerEvents.assetId, assets.id))
    .where(and(eq(ledgerEvents.userId, userId), eq(ledgerEvents.status, "CONFIRMED")))
    .orderBy(...LEDGER_ORDER);

  type Row = (typeof rows)[number];
  const byKey = new Map<string, { row: Row; events: PositionEvent[] }>();
  for (const row of rows) {
    const key = `${row.accountId}/${row.assetId}`;
    const group = byKey.get(key) ?? { row, events: [] };
    group.events.push(toPositionEvent(row));
    byKey.set(key, group);
  }

  const byAccount = new Map<string, AccountPositions>();
  // Every account's position of an asset, closed ones included: their realized P&L counts.
  const byAsset = new Map<string, AssetPosition[]>();
  for (const { row, events } of byKey.values()) {
    const account = { id: row.accountId, name: row.accountName };
    const position: AssetPosition = {
      asset: {
        id: row.assetId,
        naturalKey: row.naturalKey,
        name: row.assetName,
        currency: row.assetCurrency,
      },
      ...computePosition(events),
    };
    byAsset.set(position.asset.id, [...(byAsset.get(position.asset.id) ?? []), position]);
    if (position.quantity.isZero()) continue;
    const group = byAccount.get(account.id) ?? { account, positions: [] };
    group.positions.push(position);
    byAccount.set(account.id, group);
  }

  const combined = [...byAsset.values()]
    .map((positions) => ({ asset: positions[0]!.asset, ...combinePositions(positions) }))
    .sort(byNaturalKey);

  return {
    consolidated: combined.filter((position) => !position.quantity.isZero()),
    byAccount: [...byAccount.values()]
      .map((group) => ({ ...group, positions: group.positions.sort(byNaturalKey) }))
      .sort((a, b) => compareText(a.account.name, b.account.name)),
    closed: combined.filter((position) => position.quantity.isZero()),
  };
}

// computePosition applies events in order, so the ledger's order is the trade date's.
const LEDGER_ORDER = [asc(ledgerEvents.date), asc(ledgerEvents.createdAt), asc(ledgerEvents.id)];

/** The database or an open transaction on it. */
type Queryable = Pick<Database, "select" | "insert">;

/** Checks the account is the user's and the asset is in the catalog; returns the asset's currency. */
async function findAccountAndAsset(
  db: Queryable,
  userId: string,
  accountId: string,
  assetId: string,
  { lock = false }: { lock?: boolean } = {},
): Promise<{ ok: true; currency: Currency } | Rejected> {
  const accountQuery = db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.id, accountId), eq(accounts.userId, userId)));
  const [[account], [asset]] = await Promise.all([
    lock ? accountQuery.for("update") : accountQuery,
    db.select({ currency: assets.currency }).from(assets).where(eq(assets.id, assetId)),
  ]);
  if (!account || !asset) {
    return {
      ok: false,
      fieldErrors: {
        ...(account ? {} : { accountId: "notFound" }),
        ...(asset ? {} : { assetId: "notFound" }),
      },
    };
  }
  return { ok: true, currency: asset.currency };
}

/** One account's confirmed events for one asset, in ledger order, with their trade dates. */
async function accountAssetEvents(
  db: Queryable,
  userId: string,
  accountId: string,
  assetId: string,
): Promise<(PositionEvent & { date: string })[]> {
  const rows = await db
    .select({
      date: ledgerEvents.date,
      type: ledgerEvents.type,
      status: ledgerEvents.status,
      quantity: ledgerEvents.quantity,
      unitPrice: ledgerEvents.unitPrice,
      fees: ledgerEvents.fees,
    })
    .from(ledgerEvents)
    .where(
      and(
        eq(ledgerEvents.userId, userId),
        eq(ledgerEvents.accountId, accountId),
        eq(ledgerEvents.assetId, assetId),
        eq(ledgerEvents.status, "CONFIRMED"),
      ),
    )
    .orderBy(...LEDGER_ORDER);
  return rows.map((row) => ({ date: row.date, ...toPositionEvent(row) }));
}

function toPositionEvent(row: {
  type: PositionEvent["type"];
  status: PositionEvent["status"];
  quantity: string;
  unitPrice: string;
  fees: string;
}): PositionEvent {
  return {
    type: row.type,
    status: row.status,
    quantity: toDecimal(row.quantity),
    unitPrice: toDecimal(row.unitPrice),
    fees: toDecimal(row.fees),
  };
}

async function insertEvent(
  db: Queryable,
  values: {
    userId: string;
    accountId: string;
    assetId: string;
    type: "BUY" | "SELL";
    date: string;
    quantity: Decimal;
    unitPrice: Decimal;
    fees: Decimal;
    currency: Currency;
  },
): Promise<LedgerEvent> {
  const [event] = await db
    .insert(ledgerEvents)
    .values({
      ...values,
      status: "CONFIRMED",
      quantity: toDbNumeric(values.quantity),
      unitPrice: toDbNumeric(values.unitPrice),
      fees: toDbNumeric(values.fees),
    })
    .returning();
  if (!event) throw new Error("Insert into ledger_events returned no row.");
  return event;
}

function byNaturalKey(a: AssetPosition, b: AssetPosition): number {
  return compareText(a.asset.naturalKey, b.asset.naturalKey);
}

/** Case-insensitive, like the accounts list. */
function compareText(a: string, b: string): number {
  return a.localeCompare(b, "pt-BR", { sensitivity: "base" });
}
