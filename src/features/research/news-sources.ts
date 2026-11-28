// The news sources ingestion reads, each wrapping one provider adapter
// (ADR 0004). A source never throws for a provider failure: it returns what it
// could fetch plus a reason per failure, so one broken feed never stops the rest.
import { createFinnhubClient, type FinnhubClient } from "@/integrations/finnhub/finnhub";
import { searchGoogleNews } from "@/integrations/google-news/google-news";
import { BR_NEWS_FEEDS } from "@/integrations/rss/feeds";
import { fetchRssFeed } from "@/integrations/rss/rss";
import { todayIn } from "@/shared/dates";
import type { AssetType } from "@/shared/db/enums";
import { TIME_ZONE } from "@/shared/i18n/config";
import { newsSearchQuery, newsTerms, type NewsAsset } from "./news-terms";

/** A story as a source hands it over, before it is de-duplicated and stored. */
export type FetchedNews = {
  url: string;
  title: string;
  /** As published, possibly HTML and long; ingestion keeps only a short plain-text snippet. */
  summary: string;
  /** The outlet, e.g. "InfoMoney". */
  source: string;
  /** Null when the source gives no usable date; ingestion uses the run time then. */
  publishedAt: Date | null;
  /** Assets the source searched for. Ingestion adds every held asset the text names. */
  aboutAssetIds: string[];
};

export type NewsSourceResult = {
  items: FetchedNews[];
  /** One short English reason per failed request, for the log. */
  failures: string[];
};

export type NewsSource = {
  name: string;
  fetch(assets: readonly NewsAsset[], context: { now: Date }): Promise<NewsSourceResult>;
};

/** Finnhub covers North American companies and funds. */
const FINNHUB_TYPES: ReadonlySet<AssetType> = new Set(["US_STOCK", "US_ETF"]);

/** The job runs every 2 hours; a few days back covers missed runs and late-dated stories. */
const FINNHUB_LOOKBACK_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Every source, publishers first: when the same story also comes through
 * Google News, the stored link is then the publisher's own, not Google's redirect.
 * Finnhub needs a key; without one it reports itself skipped.
 */
export function newsSources({
  finnhubApiKey,
}: {
  finnhubApiKey: string | undefined;
}): NewsSource[] {
  return [
    ...BR_NEWS_FEEDS.map(rssNewsSource),
    googleNewsSource(),
    finnhubNewsSource(finnhubApiKey ? createFinnhubClient({ apiKey: finnhubApiKey }) : null),
  ];
}

/** A general publisher feed: its stories are matched to holdings by text alone. */
export function rssNewsSource(feed: { source: string; url: string }): NewsSource {
  return {
    name: feed.source,
    async fetch() {
      const result = await fetchRssFeed(feed.url);
      if (!result.ok) return { items: [], failures: [result.error] };
      return {
        items: result.items.map((item) => ({
          url: item.link,
          title: item.title,
          summary: item.description,
          source: feed.source,
          publishedAt: item.publishedAt,
          aboutAssetIds: [],
        })),
        failures: [],
      };
    },
  };
}

/** One Google News search per held asset with search terms, one request at a time. */
export function googleNewsSource(): NewsSource {
  return {
    name: "Google News",
    async fetch(assets) {
      const items: FetchedNews[] = [];
      const failures: string[] = [];
      for (const asset of assets) {
        const query = newsSearchQuery(asset);
        if (!query) continue;
        const result = await searchGoogleNews(query);
        if (!result.ok) {
          failures.push(`${asset.naturalKey}: ${result.error}`);
          continue;
        }
        for (const item of result.items) {
          items.push({
            url: item.url,
            title: item.title,
            summary: "",
            source: item.source,
            publishedAt: item.publishedAt,
            aboutAssetIds: [asset.id],
          });
        }
      }
      return { items, failures };
    },
  };
}

/** Company news for each held US asset, one request at a time (60 calls a minute free). */
export function finnhubNewsSource(client: FinnhubClient | null): NewsSource {
  return {
    name: "Finnhub",
    async fetch(assets, { now }) {
      const usAssets = assets.filter((asset) => FINNHUB_TYPES.has(asset.type));
      if (usAssets.length === 0) return { items: [], failures: [] };
      if (!client) {
        return {
          items: [],
          failures: [`FINNHUB_API_KEY is not set; skipped ${usAssets.length} US asset(s)`],
        };
      }

      const range = {
        from: todayIn(TIME_ZONE, new Date(now.getTime() - FINNHUB_LOOKBACK_DAYS * DAY_MS)),
        to: todayIn(TIME_ZONE, now),
      };
      const items: FetchedNews[] = [];
      const failures: string[] = [];
      for (const asset of usAssets) {
        const { ticker } = newsTerms(asset);
        if (!ticker) continue;
        const result = await client.companyNews(ticker, range);
        if (!result.ok) {
          failures.push(`${asset.naturalKey}: ${result.error}`);
          continue;
        }
        for (const item of result.items) {
          items.push({
            url: item.url,
            title: item.headline,
            summary: item.summary,
            source: item.source,
            publishedAt: item.publishedAt,
            aboutAssetIds: [asset.id],
          });
        }
      }
      return { items, failures };
    },
  };
}
