// MSW handlers that replay Google News RSS search. Test-only: nothing in the app imports this.
//
// search-petr4.xml: shape recorded live on 2026-11-28 with one
// GET /rss/search?q=PETR4&hl=pt-BR&gl=BR&ceid=BR:pt-419 (no key), trimmed to two
// items. The first item (the InfoMoney Petrobras story) is recorded as is; the
// second is synthesized in the same shape. Any other query gets an empty feed
// (synthesized from the recorded channel header).
import { readFileSync } from "node:fs";
import { http, HttpResponse } from "msw";
import { GOOGLE_NEWS_SEARCH_URL } from "../google-news";

export const SEARCH_PETR4_XML = readFileSync(
  new URL("./search-petr4.xml", import.meta.url),
  "utf8",
);

export const EMPTY_SEARCH_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><rss version="2.0"><channel><title>Google Notícias</title><description>Google Notícias</description></channel></rss>';

const xmlResponse = (xml: string) =>
  new HttpResponse(xml, { headers: { "Content-Type": "application/xml; charset=utf-8" } });

/** Searches mentioning PETR4 get the recorded results; any other search finds nothing. */
export const googleNewsFromFixtures = http.get(GOOGLE_NEWS_SEARCH_URL, ({ request }) => {
  const query = new URL(request.url).searchParams.get("q") ?? "";
  return xmlResponse(query.includes("PETR4") ? SEARCH_PETR4_XML : EMPTY_SEARCH_XML);
});

/** Google News failing with HTTP 503. */
export const googleNewsDown = http.get(
  GOOGLE_NEWS_SEARCH_URL,
  () => new HttpResponse("Service Unavailable", { status: 503 }),
);
