// MSW handlers that replay Finnhub company news. Test-only: nothing in the app imports this.
//
// company-news-voo.json is synthesized, not recorded: the endpoint needs a
// personal API key, and Finnhub's terms forbid redistributing its data. It
// follows the documented response of GET /api/v1/company-news (an array of
// { category, datetime (Unix seconds), headline, id, image, related, source,
// summary, url }). Any other symbol gets an empty array, which is what
// Finnhub returns for a symbol without news.
import { http, HttpResponse } from "msw";
import { FINNHUB_BASE_URL } from "../finnhub";
import voo from "./company-news-voo.json";

export const FINNHUB_COMPANY_NEWS_URL = `${FINNHUB_BASE_URL}/api/v1/company-news`;

const NEWS_BY_SYMBOL: Record<string, unknown> = { VOO: voo };

/** Company news from the fixtures; records every symbol asked for. */
export function finnhubFromFixtures(requested: string[] = []) {
  return http.get(FINNHUB_COMPANY_NEWS_URL, ({ request }) => {
    const symbol = new URL(request.url).searchParams.get("symbol") ?? "";
    requested.push(symbol);
    return HttpResponse.json(NEWS_BY_SYMBOL[symbol] ?? []);
  });
}

/** Finnhub's answer to a wrong key (HTTP 401). */
export const finnhubInvalidKey = http.get(FINNHUB_COMPANY_NEWS_URL, () =>
  HttpResponse.json({ error: "Invalid API key." }, { status: 401 }),
);

export const finnhubRateLimited = http.get(FINNHUB_COMPANY_NEWS_URL, () =>
  HttpResponse.json({ error: "API limit reached. Please try again later." }, { status: 429 }),
);
