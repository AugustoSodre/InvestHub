// Finnhub adapter (ADR 0004): company news for US assets. Personal use only,
// no redistribution. The key comes in as an argument from the caller, which
// reads it with serverEnv(); it is sent as a header so it never lands in a URL.
import { z } from "zod";

export const FINNHUB_BASE_URL = "https://finnhub.io";

const REQUEST_TIMEOUT_MS = 15_000;

export type FinnhubNews = {
  headline: string;
  /** May be empty. */
  summary: string;
  url: string;
  /** The outlet, e.g. "Yahoo" or "MarketWatch". */
  source: string;
  publishedAt: Date;
};

export type FinnhubNewsResult =
  | { ok: true; items: FinnhubNews[] }
  /** `error` is a short English reason for the log. */
  | { ok: false; error: string };

export interface FinnhubClient {
  /**
   * News about one North American company or fund, published between `from`
   * and `to` (YYYY-MM-DD, inclusive). Never throws.
   */
  companyNews(symbol: string, range: { from: string; to: string }): Promise<FinnhubNewsResult>;
}

const companyNewsResponse = z.array(
  z.object({
    headline: z.string(),
    summary: z.string().nullish(),
    url: z.string(),
    source: z.string().nullish(),
    /** Unix seconds. */
    datetime: z.number(),
  }),
);

export function createFinnhubClient({
  apiKey,
  baseUrl = FINNHUB_BASE_URL,
}: {
  apiKey: string;
  baseUrl?: string;
}): FinnhubClient {
  async function companyNews(
    symbol: string,
    { from, to }: { from: string; to: string },
  ): Promise<FinnhubNewsResult> {
    const url = new URL("/api/v1/company-news", baseUrl);
    url.searchParams.set("symbol", symbol);
    url.searchParams.set("from", from);
    url.searchParams.set("to", to);

    let body: unknown;
    try {
      const response = await fetch(url, {
        headers: { "X-Finnhub-Token": apiKey },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };
      body = await response.json();
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "request failed" };
    }

    const parsed = companyNewsResponse.safeParse(body);
    if (!parsed.success) return { ok: false, error: "unexpected response" };
    return {
      ok: true,
      items: parsed.data.map((item) => ({
        headline: item.headline,
        summary: item.summary ?? "",
        url: item.url,
        source: item.source || "Finnhub",
        publishedAt: new Date(item.datetime * 1000),
      })),
    };
  }

  return { companyNews };
}
