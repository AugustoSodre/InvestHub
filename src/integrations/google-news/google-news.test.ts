import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../../../test/msw/server";
import { googleNewsDown, googleNewsFromFixtures } from "./fixtures/handlers";
import { GOOGLE_NEWS_SEARCH_URL, searchGoogleNews } from "./google-news";

describe("searchGoogleNews", () => {
  it("searches Brazilian Portuguese news for the query", async () => {
    let url: URL | undefined;
    server.use(
      http.get(GOOGLE_NEWS_SEARCH_URL, ({ request }) => {
        url = new URL(request.url);
        return HttpResponse.text("<rss><channel></channel></rss>");
      }),
    );

    await searchGoogleNews('"PETR4" OR "Petrobras"');

    expect(url?.searchParams.get("q")).toBe('"PETR4" OR "Petrobras"');
    expect(url?.searchParams.get("hl")).toBe("pt-BR");
    expect(url?.searchParams.get("gl")).toBe("BR");
    expect(url?.searchParams.get("ceid")).toBe("BR:pt-419");
  });

  it("names each result's outlet and drops the outlet from the headline", async () => {
    server.use(googleNewsFromFixtures);

    const result = await searchGoogleNews('"PETR4"');

    expect(result).toEqual({
      ok: true,
      items: [
        {
          title: "Por que Petrobras caiu mais de 2% e pressionou o Ibovespa nesta sexta?",
          url: expect.stringMatching(/^https:\/\/news\.google\.com\/rss\/articles\/CBMinwFBVV95/),
          source: "InfoMoney",
          publishedAt: new Date("2026-11-27T21:52:46Z"),
        },
        {
          title: "Petrobras aprova novo plano de investimentos de US$ 110 bilhões até 2031",
          url: expect.stringMatching(/^https:\/\/news\.google\.com\/rss\/articles\//),
          source: "Valor Econômico",
          publishedAt: new Date("2026-11-26T22:30:00Z"),
        },
      ],
    });
  });

  it("keeps a headline as is when the outlet is unknown", async () => {
    server.use(
      http.get(GOOGLE_NEWS_SEARCH_URL, () =>
        HttpResponse.text(
          "<rss><channel><item><title>Alta do dólar - análise</title><link>https://news.google.com/rss/articles/x</link></item></channel></rss>",
        ),
      ),
    );

    expect(await searchGoogleNews('"VALE3"')).toEqual({
      ok: true,
      items: [
        {
          title: "Alta do dólar - análise",
          url: "https://news.google.com/rss/articles/x",
          source: "Google Notícias",
          publishedAt: null,
        },
      ],
    });
  });

  it("reports a failure instead of throwing", async () => {
    server.use(googleNewsDown);

    expect(await searchGoogleNews('"PETR4"')).toEqual({ ok: false, error: "HTTP 503" });
  });
});
