// Yahoo Finance adapter over `yahoo-finance2` (ADR 0004). Unofficial and
// unendorsed, so it is always behind this interface and never the only path:
// a fallback for B3 quotes and the source of history before day one.
// Server-side only.
import YahooFinance from "yahoo-finance2";
import { fromJsonNumber, type Decimal } from "@/shared/decimal";

/** Where yahoo-finance2 sends chart requests (its default host). */
export const YAHOO_CHART_URL = "https://query2.finance.yahoo.com/v8/finance/chart";

/** A hung request would hold the refresh, so every call gets a deadline. */
const REQUEST_TIMEOUT_MS = 15_000;

/** How far back `quote` asks for bars; only the chart's meta (latest price) is read. */
const QUOTE_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

/** Decimal places when Yahoo gives no price hint. */
const DEFAULT_PRICE_DECIMALS = 2;

export type YahooError = "rateLimited" | "notFound" | "unavailable";

/** A symbol's latest price, e.g. PETR4.SA. */
export type YahooQuote = {
  symbol: string;
  price: Decimal;
  /** As Yahoo reports it, e.g. "BRL". */
  currency: string;
  marketTime: Date;
};

/** One session's close. `time` is the bar's timestamp (the session's open). */
export type YahooDailyClose = { time: Date; close: Decimal };

export type YahooQuoteResult = { ok: true; quote: YahooQuote } | { ok: false; error: YahooError };

export type YahooDailyClosesResult =
  | { ok: true; currency: string; closes: YahooDailyClose[] }
  | { ok: false; error: YahooError };

export interface YahooClient {
  /** The latest price. Never throws: failures come back as error codes. */
  quote(symbol: string, options?: { now?: Date }): Promise<YahooQuoteResult>;
  /** Daily closes with bars from `from` up to `to`. Never throws. */
  dailyCloses(symbol: string, range: { from: Date; to: Date }): Promise<YahooDailyClosesResult>;
}

// Quiet: failures come back as error codes, so the library's own logging is noise.
const silent = () => {};

export function createYahooClient(): YahooClient {
  const yahoo = new YahooFinance({
    // On errors the library would otherwise call the npm registry to check its version.
    versionCheck: false,
    suppressNotices: ["yahooSurvey"],
    validation: { logErrors: false, logOptionsErrors: false },
    logger: { info: silent, warn: silent, error: silent, debug: silent, dir: silent },
    // One request at a time: an unofficial endpoint deserves a light touch.
    queue: { concurrency: 1 },
  });

  async function chart(symbol: string, from: Date, to: Date) {
    return yahoo.chart(
      symbol,
      { period1: from, period2: to, interval: "1d", events: "" },
      { fetchOptions: { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) } },
    );
  }

  async function quote(
    symbol: string,
    { now = new Date() }: { now?: Date } = {},
  ): Promise<YahooQuoteResult> {
    try {
      const { meta } = await chart(symbol, new Date(now.getTime() - QUOTE_LOOKBACK_MS), now);
      return {
        ok: true,
        quote: {
          symbol: meta.symbol,
          price: roundPrice(meta.regularMarketPrice, meta.priceHint),
          currency: meta.currency,
          marketTime: meta.regularMarketTime,
        },
      };
    } catch (error) {
      return { ok: false, error: errorFor(error) };
    }
  }

  async function dailyCloses(
    symbol: string,
    { from, to }: { from: Date; to: Date },
  ): Promise<YahooDailyClosesResult> {
    try {
      const { meta, quotes } = await chart(symbol, from, to);
      const closes: YahooDailyClose[] = [];
      for (const bar of quotes) {
        // Yahoo leaves a null close on sessions it has no trade for.
        if (bar.close === null || bar.close === undefined) continue;
        closes.push({ time: bar.date, close: roundPrice(bar.close, meta.priceHint) });
      }
      return { ok: true, currency: meta.currency, closes };
    } catch (error) {
      return { ok: false, error: errorFor(error) };
    }
  }

  return { quote, dailyCloses };
}

/**
 * Yahoo stores bar prices as 32-bit floats (37.29 arrives as
 * 37.290000915527344). `priceHint` is the instrument's tick precision, so
 * rounding to it gives back the traded price.
 */
function roundPrice(value: number, priceHint: number | undefined): Decimal {
  return fromJsonNumber(value).toDecimalPlaces(priceHint ?? DEFAULT_PRICE_DECIMALS);
}

function errorFor(error: unknown): YahooError {
  if (!(error instanceof Error)) return "unavailable";
  // yahoo-finance2's HTTPError carries the status as `code`.
  if ("code" in error && error.code === 429) return "rateLimited";
  // A 404 body ("No data found, symbol may be delisted") becomes a plain Error.
  if (/no data found|not found/i.test(error.message)) return "notFound";
  return "unavailable";
}
