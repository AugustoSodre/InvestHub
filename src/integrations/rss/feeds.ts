/**
 * Brazilian financial news feeds (ADR 0004). General feeds, not searches: the
 * research module matches their items to holdings by ticker and name. Only
 * the headline, a short snippet and the link may be shown.
 */
export const BR_NEWS_FEEDS = [
  { source: "InfoMoney", url: "https://www.infomoney.com.br/feed/" },
  { source: "Money Times", url: "https://www.moneytimes.com.br/feed/" },
  { source: "Valor", url: "https://pox.globo.com/rss/valor/" },
] as const;

export type BrNewsFeed = (typeof BR_NEWS_FEEDS)[number];
