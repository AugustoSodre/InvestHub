import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../../../test/msw/server";
import {
  INFOMONEY_XML,
  MONEY_TIMES_XML,
  VALOR_XML,
  feedDown,
  feedUrl,
  rssResponse,
} from "./fixtures/handlers";
import { fetchRssFeed, parseRss } from "./rss";

describe("parseRss", () => {
  it("reads each item's title, link, description and publication date", () => {
    const items = parseRss(MONEY_TIMES_XML);

    expect(items).toEqual([
      {
        title:
          "Petrobras (PETR4) e as ações favoritas para iniciar a semana; confira as recomendações",
        link: "https://www.moneytimes.com.br/petrobras-petr4-e-as-acoes-favoritas-para-iniciar-a-semana-confira-as-recomendacoes-jcav/",
        description: expect.stringContaining("a Petrobras (PETR3; PETR4) figura entre"),
        publishedAt: new Date("2026-11-28T14:51:45Z"),
        sourceName: null,
      },
    ]);
  });

  it("keeps the description's HTML as is and ignores the full article", () => {
    const [, petrobras] = parseRss(INFOMONEY_XML) ?? [];

    expect(petrobras?.description).toContain("<p>As ações da Petrobras (PETR4) recuaram");
    expect(JSON.stringify(parseRss(INFOMONEY_XML))).not.toContain("Full article text");
  });

  it("decodes XML entities in links", () => {
    const [, petrobras] = parseRss(INFOMONEY_XML) ?? [];

    expect(petrobras?.link).toBe(
      "https://www.infomoney.com.br/mercados/por-que-petrobras-caiu-mais-de-2-e-pressionou-o-ibovespa-nesta-sexta/?utm_source=rss&utm_medium=feed",
    );
  });

  it("joins a description that mixes CDATA and text", () => {
    const [item] = parseRss(VALOR_XML) ?? [];

    expect(item?.description).toContain('<img src="https://s2-valor.glbimg.com/selic.avif" />');
    expect(item?.description).toContain("A maioria dos economistas consultados");
    expect(item?.publishedAt).toEqual(new Date("2026-11-28T22:10:00Z"));
  });

  it("reads the <source> element Google News uses to name the outlet", () => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
      <item><title>Headline - InfoMoney</title><link>https://news.google.com/rss/articles/abc?oc=5</link>
      <pubDate>Fri, 27 Nov 2026 21:52:46 GMT</pubDate>
      <source url="https://www.infomoney.com.br">InfoMoney</source></item>
      </channel></rss>`;

    expect(parseRss(xml)).toEqual([
      {
        title: "Headline - InfoMoney",
        link: "https://news.google.com/rss/articles/abc?oc=5",
        description: "",
        publishedAt: new Date("2026-11-27T21:52:46Z"),
        sourceName: "InfoMoney",
      },
    ]);
  });

  it("skips items without a title or link and leaves a bad date empty", () => {
    const xml = `<rss><channel>
      <item><title>No link</title></item>
      <item><link>https://example.com/no-title</link></item>
      <item><title>Bad date</title><link>https://example.com/a</link><pubDate>someday</pubDate></item>
      </channel></rss>`;

    expect(parseRss(xml)).toEqual([
      {
        title: "Bad date",
        link: "https://example.com/a",
        description: "",
        publishedAt: null,
        sourceName: null,
      },
    ]);
  });

  it("returns an empty list for a feed with no items and null for something that is not RSS", () => {
    expect(parseRss("<rss><channel><title>empty</title></channel></rss>")).toEqual([]);
    expect(parseRss("<html><body>Not a feed</body></html>")).toBeNull();
    expect(parseRss("")).toBeNull();
  });
});

describe("fetchRssFeed", () => {
  it("fetches and parses a feed", async () => {
    server.use(http.get(feedUrl("Money Times"), () => rssResponse(MONEY_TIMES_XML)));

    const result = await fetchRssFeed(feedUrl("Money Times"));

    expect(result).toMatchObject({ ok: true, items: [{ title: expect.stringMatching(/^Petrobras/) }] });
  });

  it("reports an HTTP error", async () => {
    server.use(feedDown("Valor"));

    expect(await fetchRssFeed(feedUrl("Valor"))).toEqual({ ok: false, error: "HTTP 503" });
  });

  it("reports a network failure", async () => {
    server.use(http.get(feedUrl("Valor"), () => HttpResponse.error()));

    expect(await fetchRssFeed(feedUrl("Valor"))).toMatchObject({ ok: false });
  });

  it("reports a body that is not a feed", async () => {
    server.use(http.get(feedUrl("Valor"), () => HttpResponse.text("<html></html>")));

    expect(await fetchRssFeed(feedUrl("Valor"))).toEqual({ ok: false, error: "not an RSS feed" });
  });
});
