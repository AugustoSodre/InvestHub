// Google News RSS search adapter (ADR 0004). Terms of use: personal,
// non-commercial feed-reader use only, so the public demo never calls it.
import { fetchRssFeed } from "@/integrations/rss/rss";

export const GOOGLE_NEWS_SEARCH_URL = "https://news.google.com/rss/search";

/** Shown as the source when a result does not name its outlet. */
const FALLBACK_SOURCE = "Google Notícias";

export type GoogleNewsItem = {
  /** The headline without the " - Outlet" suffix Google News appends. */
  title: string;
  /** Google's redirect link to the article; the original URL is not in the feed. */
  url: string;
  /** The outlet that published the story, e.g. "InfoMoney". */
  source: string;
  publishedAt: Date | null;
};

export type GoogleNewsResult =
  | { ok: true; items: GoogleNewsItem[] }
  /** `error` is a short English reason for the log. */
  | { ok: false; error: string };

/**
 * Searches Google News in Brazilian Portuguese. The query uses Google's
 * syntax (`"PETR4" OR "Petrobras"`). Never throws.
 */
export async function searchGoogleNews(query: string): Promise<GoogleNewsResult> {
  const url = new URL(GOOGLE_NEWS_SEARCH_URL);
  url.searchParams.set("q", query);
  url.searchParams.set("hl", "pt-BR");
  url.searchParams.set("gl", "BR");
  url.searchParams.set("ceid", "BR:pt-419");

  const result = await fetchRssFeed(url);
  if (!result.ok) return result;
  return {
    ok: true,
    // The description only repeats the headline and outlet as HTML, so it is dropped.
    items: result.items.map(({ title, link, publishedAt, sourceName }) => ({
      title: withoutOutlet(title, sourceName),
      url: link,
      source: sourceName ?? FALLBACK_SOURCE,
      publishedAt,
    })),
  };
}

function withoutOutlet(title: string, outlet: string | null): string {
  const suffix = ` - ${outlet}`;
  return outlet && title.endsWith(suffix) ? title.slice(0, -suffix.length).trim() : title;
}
