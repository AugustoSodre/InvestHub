// MSW handlers that replay the Brazilian news feeds. Test-only: nothing in the app imports this.
//
// Shapes recorded live on 2026-11-28 with one GET per feed (no key needed),
// trimmed to a few items and the elements the adapter reads:
// - infomoney.xml: https://www.infomoney.com.br/feed/ (WordPress, HTML description in CDATA).
//   The first item is recorded as is. The two Petrobras items are synthesized in
//   the same shape so tests have a story Google News also carries, and one that
//   names PETR4 and VALE3; the `utm_*` parameters on one link are synthesized too.
// - moneytimes.xml: https://www.moneytimes.com.br/feed/ (WordPress, plain-text description).
//   Recorded as is.
// - valor.xml: https://pox.globo.com/rss/valor/ (Globo; description mixes CDATA and text).
//   Same shape as recorded, with a synthesized, asset-free story.
// `content:encoded` (the full article) is replaced with a marker: the adapter must ignore it.
import { readFileSync } from "node:fs";
import { http, HttpResponse } from "msw";
import { BR_NEWS_FEEDS } from "../feeds";

const fixture = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");

export const INFOMONEY_XML = fixture("infomoney.xml");
export const MONEY_TIMES_XML = fixture("moneytimes.xml");
export const VALOR_XML = fixture("valor.xml");

const XML_BY_SOURCE: Record<string, string> = {
  InfoMoney: INFOMONEY_XML,
  "Money Times": MONEY_TIMES_XML,
  Valor: VALOR_XML,
};

/** The URL configured for one of the Brazilian feeds. */
export function feedUrl(source: string): string {
  const feed = BR_NEWS_FEEDS.find((f) => f.source === source);
  if (!feed) throw new Error(`No feed named ${source}.`);
  return feed.url;
}

/** Replays an XML body as the given feed, the way the publishers serve it. */
export function rssResponse(xml: string) {
  return new HttpResponse(xml, {
    headers: { "Content-Type": "application/rss+xml; charset=UTF-8" },
  });
}

/** Every Brazilian feed answered from its fixture. */
export const brNewsFeedsFromFixtures = BR_NEWS_FEEDS.map((feed) =>
  http.get(feed.url, () => rssResponse(XML_BY_SOURCE[feed.source] ?? "")),
);

/** One feed failing with HTTP 503. */
export function feedDown(source: string) {
  return http.get(feedUrl(source), () => new HttpResponse("Service Unavailable", { status: 503 }));
}
