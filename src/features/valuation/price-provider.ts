// The price adapter interface. Provider adapters in src/integrations speak
// their own symbols (PETR4 on brapi, PETR4.SA on Yahoo); these wrappers map a
// catalog asset to them and turn market times into São Paulo trading days.
import type { BrapiClient } from "@/integrations/brapi/brapi";
import type { YahooClient } from "@/integrations/yahoo/yahoo";
import { todayIn } from "@/shared/dates";
import type { Decimal } from "@/shared/decimal";
import { TIME_ZONE } from "@/shared/i18n/config";

/** The asset fields a provider needs. Natural keys look like `PETR4@B3`. */
export type PricedAsset = { naturalKey: string };

/** A price for one trading day (YYYY-MM-DD in São Paulo), in `currency` as the provider reports it. */
export type DailyPrice = { date: string; close: Decimal; currency: string };

export type LatestPriceResult = { ok: true; price: DailyPrice } | { ok: false; error: string };

export type DailyClosesResult =
  { ok: true; prices: DailyPrice[] } | { ok: false; error: string };

/** A source of latest prices. Never throws: failures come back as the provider's error code. */
export interface PriceProvider {
  readonly source: "brapi" | "yahoo";
  latestPrice(asset: PricedAsset): Promise<LatestPriceResult>;
}

/** A source of daily history, for backfilling days before the app's own snapshots. */
export interface HistoryProvider {
  readonly source: "yahoo";
  /** Closes from `from` (included) to `to` (excluded), both YYYY-MM-DD. */
  dailyCloses(asset: PricedAsset, range: { from: string; to: string }): Promise<DailyClosesResult>;
}

/** The ticker part of a B3 natural key: PETR4@B3 → PETR4. */
export function b3Ticker(naturalKey: string): string {
  return naturalKey.split("@")[0]!;
}

/** Midnight in São Paulo, which has had no daylight saving time since 2019. */
function startOfDay(date: string): Date {
  return new Date(`${date}T00:00:00-03:00`);
}

export function brapiPriceProvider(brapi: Pick<BrapiClient, "quote">): PriceProvider {
  return {
    source: "brapi",
    async latestPrice(asset) {
      const result = await brapi.quote(b3Ticker(asset.naturalKey));
      if (!result.ok) return result;
      const { price, currency, marketTime } = result.quote;
      return { ok: true, price: { date: todayIn(TIME_ZONE, marketTime), close: price, currency } };
    },
  };
}

/** Yahoo lists B3 tickers with a `.SA` suffix. */
export function yahooPriceProvider(
  yahoo: YahooClient,
  { now = () => new Date() }: { now?: () => Date } = {},
): PriceProvider & HistoryProvider {
  const symbol = (asset: PricedAsset) => `${b3Ticker(asset.naturalKey)}.SA`;
  return {
    source: "yahoo",
    async latestPrice(asset) {
      const result = await yahoo.quote(symbol(asset), { now: now() });
      if (!result.ok) return result;
      const { price, currency, marketTime } = result.quote;
      return { ok: true, price: { date: todayIn(TIME_ZONE, marketTime), close: price, currency } };
    },
    async dailyCloses(asset, { from, to }) {
      const result = await yahoo.dailyCloses(symbol(asset), {
        from: startOfDay(from),
        to: startOfDay(to),
      });
      if (!result.ok) return result;
      return {
        ok: true,
        prices: result.closes.map(({ time, close }) => ({
          date: todayIn(TIME_ZONE, time),
          close,
          currency: result.currency,
        })),
      };
    },
  };
}
