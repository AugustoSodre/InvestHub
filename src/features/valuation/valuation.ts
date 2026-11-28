import { desc, eq, inArray, sql } from "drizzle-orm";
import type { AccountPositions, AssetPosition, Positions } from "@/features/ledger/ledger";
import { listHeldAssets, type HeldAsset } from "@/features/ledger/ledger";
import { previousWeekday, todayIn } from "@/shared/dates";
import type { Database } from "@/shared/db/client";
import type { AssetType, PriceSource } from "@/shared/db/enums";
import { assetPriceStatus, priceSnapshots, throttles } from "@/shared/db/schema";
import { toDbNumeric, toDecimal, type Decimal } from "@/shared/decimal";
import { TIME_ZONE } from "@/shared/i18n/config";
import { valuePosition, type MarketValuation } from "./market-value";
import type { DailyPrice, HistoryProvider, PriceProvider } from "./price-provider";

/** brapi is the primary for B3 assets; Yahoo is the fallback and the history source. */
export type PriceProviders = {
  brapi: PriceProvider;
  yahoo: PriceProvider & HistoryProvider;
};

export type RefreshOptions = {
  /** The run's clock: decides "today" in São Paulo and stamps `fetchedAt`. */
  now: Date;
  log: (line: string) => void;
};

export type RefreshSummary = {
  /** Assets with a new or updated snapshot. */
  priced: { naturalKey: string; source: PriceSource; date: string }[];
  /** Assets no provider could price; their previous snapshot stays. */
  failed: { naturalKey: string; errors: string[] }[];
  /** Assets whose history was backfilled, with the number of days added. */
  backfilled: { naturalKey: string; days: number }[];
};

/** B3-listed types: priced by brapi, with Yahoo (.SA) as the fallback. Others come in later slices. */
const B3_TYPES: ReadonlySet<AssetType> = new Set(["BR_STOCK", "FII", "BDR", "BR_ETF"]);

/** The manual refresh runs at most once per window, whatever the number of clicks. */
export const MANUAL_REFRESH_THROTTLE_SECONDS = 60;
const MANUAL_REFRESH_KEY = "manual-price-refresh";

/**
 * Snapshots the latest price of every held B3 asset and backfills missing
 * history. Assets go one at a time (brapi allows one request at a time). For
 * each asset the providers are tried in order (brapi, then Yahoo; Yahoo first
 * if that is the asset's price source) until one answers; the snapshot is
 * upserted on (asset, day), so running twice a day keeps one row. When every
 * provider fails the previous snapshot stays, the failure is recorded (the UI
 * shows the price as stale) and the run moves on to the next asset.
 */
export async function refreshPrices(
  db: Database,
  providers: PriceProviders,
  { now, log }: RefreshOptions,
): Promise<RefreshSummary> {
  const summary: RefreshSummary = { priced: [], failed: [], backfilled: [] };
  const today = todayIn(TIME_ZONE, now);
  const held = (await listHeldAssets(db)).filter((asset) => B3_TYPES.has(asset.type));

  for (const asset of held) {
    const outcome = await snapshotLatest(db, asset, chainFor(asset, providers), { now, log });
    if (outcome.ok) summary.priced.push(outcome.priced);
    else summary.failed.push({ naturalKey: asset.naturalKey, errors: outcome.errors });

    const days = await backfill(db, asset, providers.yahoo, { today, log });
    if (days !== null) summary.backfilled.push({ naturalKey: asset.naturalKey, days });
  }
  return summary;
}

export type PriceRefreshRequest =
  | { status: "refreshed"; summary: RefreshSummary }
  | { status: "throttled"; retryAfterSeconds: number };

/**
 * "Atualizar agora": refreshes prices at most once every 60 s. A request
 * inside the window calls no provider and says how long to wait. The window is
 * claimed atomically in Postgres, so two clicks racing each other still run once.
 */
export async function requestPriceRefresh(
  db: Database,
  providers: PriceProviders,
  options: RefreshOptions,
): Promise<PriceRefreshRequest> {
  const windowStart = new Date(options.now.getTime() - MANUAL_REFRESH_THROTTLE_SECONDS * 1000);
  const [claimed] = await db
    .insert(throttles)
    .values({ key: MANUAL_REFRESH_KEY, lastRunAt: options.now })
    .onConflictDoUpdate({
      target: throttles.key,
      set: { lastRunAt: options.now },
      setWhere: sql`${throttles.lastRunAt} <= ${windowStart.toISOString()}`,
    })
    .returning();

  if (!claimed) {
    const [current] = await db
      .select({ lastRunAt: throttles.lastRunAt })
      .from(throttles)
      .where(eq(throttles.key, MANUAL_REFRESH_KEY));
    const elapsedMs = options.now.getTime() - (current?.lastRunAt.getTime() ?? 0);
    return {
      status: "throttled",
      retryAfterSeconds: Math.max(
        1,
        Math.ceil(MANUAL_REFRESH_THROTTLE_SECONDS - elapsedMs / 1000),
      ),
    };
  }
  return { status: "refreshed", summary: await refreshPrices(db, providers, options) };
}

/** An asset's latest stored price, for display. */
export type AssetPrice = {
  close: Decimal;
  /** The trading day the price is from ("cotação de DD/MM"). */
  date: string;
  source: PriceSource;
  /**
   * The price may be out of date: the last refresh could not reach any
   * provider for the asset, or the price is older than the previous weekday
   * (the job did not run). Weekday-based until the B3 holiday calendar (S10)
   * lands, so the day after a holiday can flag a price that is in fact current.
   */
  stale: boolean;
};

/** The latest snapshot of each asset that has one, keyed by asset id. `today` is YYYY-MM-DD in São Paulo. */
export async function latestPrices(
  db: Database,
  assetIds: readonly string[],
  { today }: { today: string },
): Promise<Map<string, AssetPrice>> {
  if (assetIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([priceSnapshots.assetId], {
      assetId: priceSnapshots.assetId,
      date: priceSnapshots.date,
      close: priceSnapshots.close,
      source: priceSnapshots.source,
      lastFailureAt: assetPriceStatus.lastFailureAt,
    })
    .from(priceSnapshots)
    .leftJoin(assetPriceStatus, eq(assetPriceStatus.assetId, priceSnapshots.assetId))
    .where(inArray(priceSnapshots.assetId, [...assetIds]))
    .orderBy(priceSnapshots.assetId, desc(priceSnapshots.date));

  const oldestFresh = previousWeekday(today);
  return new Map(
    rows.map((row) => [
      row.assetId,
      {
        close: toDecimal(row.close),
        date: row.date,
        source: row.source,
        stale: row.lastFailureAt !== null || row.date < oldestFresh,
      },
    ]),
  );
}

/** A position with its latest price and what it is worth at that price; both null without a price. */
export type ValuedPosition = AssetPosition & {
  price: AssetPrice | null;
  valuation: MarketValuation | null;
};

export type ValuedPositions = {
  consolidated: ValuedPosition[];
  byAccount: (Omit<AccountPositions, "positions"> & { positions: ValuedPosition[] })[];
};

/** Attaches each position's latest price and market valuation (market value, unrealized P&L). */
export function valuePositions(
  positions: Positions,
  prices: ReadonlyMap<string, AssetPrice>,
): ValuedPositions {
  const value = (position: AssetPosition): ValuedPosition => {
    const price = prices.get(position.asset.id) ?? null;
    return { ...position, price, valuation: price ? valuePosition(position, price.close) : null };
  };
  return {
    consolidated: positions.consolidated.map(value),
    byAccount: positions.byAccount.map((group) => ({
      ...group,
      positions: group.positions.map(value),
    })),
  };
}

function chainFor(asset: HeldAsset, { brapi, yahoo }: PriceProviders): PriceProvider[] {
  return asset.priceSource === "yahoo" ? [yahoo, brapi] : [brapi, yahoo];
}

type SnapshotOutcome =
  | { ok: true; priced: RefreshSummary["priced"][number] }
  | { ok: false; errors: string[] };

async function snapshotLatest(
  db: Database,
  asset: HeldAsset,
  chain: PriceProvider[],
  { now, log }: RefreshOptions,
): Promise<SnapshotOutcome> {
  const errors: string[] = [];
  for (const [index, provider] of chain.entries()) {
    const result = await provider.latestPrice(asset);
    const error = !result.ok
      ? result.error
      : result.price.currency !== asset.currency
        ? "currencyMismatch"
        : null;

    if (result.ok && error === null) {
      await upsertSnapshot(db, asset, result.price, provider.source, now);
      await db
        .insert(assetPriceStatus)
        .values({ assetId: asset.id })
        .onConflictDoUpdate({
          target: assetPriceStatus.assetId,
          set: { lastFailureAt: null, lastFailure: null },
        });
      return {
        ok: true,
        priced: { naturalKey: asset.naturalKey, source: provider.source, date: result.price.date },
      };
    }

    errors.push(`${provider.source}:${error}`);
    const next = chain[index + 1];
    if (next) {
      log(
        `[prices] ${asset.naturalKey}: ${provider.source} failed (${error}), falling back to ${next.source}`,
      );
    }
  }

  const lastFailure = errors.join(" ");
  await db
    .insert(assetPriceStatus)
    .values({ assetId: asset.id, lastFailureAt: now, lastFailure })
    .onConflictDoUpdate({
      target: assetPriceStatus.assetId,
      set: { lastFailureAt: now, lastFailure },
    });
  log(
    `[prices] ${asset.naturalKey}: no provider could price it (${lastFailure}), keeping the previous snapshot`,
  );
  return { ok: false, errors };
}

async function upsertSnapshot(
  db: Database,
  asset: HeldAsset,
  price: DailyPrice,
  source: PriceSource,
  fetchedAt: Date,
) {
  const values = {
    close: toDbNumeric(price.close),
    currency: asset.currency,
    source,
    fetchedAt,
  };
  await db
    .insert(priceSnapshots)
    .values({ assetId: asset.id, date: price.date, ...values })
    .onConflictDoUpdate({ target: [priceSnapshots.assetId, priceSnapshots.date], set: values });
}

/**
 * Stores Yahoo's daily closes from the asset's first buy up to yesterday,
 * unless history already reaches that far back. Days that already have a
 * snapshot keep it: the app's own snapshots win over backfilled history.
 * Returns the number of days added, or null when nothing was asked for or the
 * request failed (it is retried on the next run).
 */
async function backfill(
  db: Database,
  asset: HeldAsset,
  history: HistoryProvider,
  { today, log }: { today: string; log: (line: string) => void },
): Promise<number | null> {
  const [status] = await db
    .select({ backfilledFrom: assetPriceStatus.backfilledFrom })
    .from(assetPriceStatus)
    .where(eq(assetPriceStatus.assetId, asset.id));
  const from = asset.firstBuyDate;
  if (status?.backfilledFrom && status.backfilledFrom <= from) return null;

  let added = 0;
  if (from < today) {
    const result = await history.dailyCloses(asset, { from, to: today });
    if (!result.ok) {
      log(`[prices] ${asset.naturalKey}: history backfill from ${history.source} failed (${result.error})`);
      return null;
    }
    const rows = result.prices
      .filter((price) => price.date >= from && price.date < today)
      .filter((price) => price.currency === asset.currency)
      .map((price) => ({
        assetId: asset.id,
        date: price.date,
        close: toDbNumeric(price.close),
        currency: asset.currency,
        source: history.source,
      }));
    // Postgres caps a statement at 65,535 parameters; 1,000 rows of 5 stay well under.
    for (let start = 0; start < rows.length; start += 1000) {
      const inserted = await db
        .insert(priceSnapshots)
        .values(rows.slice(start, start + 1000))
        .onConflictDoNothing({ target: [priceSnapshots.assetId, priceSnapshots.date] })
        .returning({ id: priceSnapshots.id });
      added += inserted.length;
    }
  }

  await db
    .insert(assetPriceStatus)
    .values({ assetId: asset.id, backfilledFrom: from })
    .onConflictDoUpdate({ target: assetPriceStatus.assetId, set: { backfilledFrom: from } });
  return from < today ? added : null;
}
