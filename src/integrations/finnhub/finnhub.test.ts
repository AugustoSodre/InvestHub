import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../../../test/msw/server";
import {
  FINNHUB_COMPANY_NEWS_URL,
  finnhubFromFixtures,
  finnhubInvalidKey,
  finnhubRateLimited,
} from "./fixtures/handlers";
import { createFinnhubClient } from "./finnhub";

const RANGE = { from: "2026-11-25", to: "2026-11-28" };

describe("finnhub companyNews", () => {
  it("asks for the symbol's news in the date range, with the key in a header", async () => {
    let url: URL | undefined;
    let token: string | null = null;
    server.use(
      http.get(FINNHUB_COMPANY_NEWS_URL, ({ request }) => {
        url = new URL(request.url);
        token = request.headers.get("x-finnhub-token");
        return HttpResponse.json([]);
      }),
    );

    await createFinnhubClient({ apiKey: "test-key" }).companyNews("VOO", RANGE);

    expect(url?.searchParams.get("symbol")).toBe("VOO");
    expect(url?.searchParams.get("from")).toBe("2026-11-25");
    expect(url?.searchParams.get("to")).toBe("2026-11-28");
    expect(token).toBe("test-key");
    expect(url?.toString()).not.toContain("test-key");
  });

  it("parses headlines, summaries, links, sources and dates", async () => {
    server.use(finnhubFromFixtures());

    const result = await createFinnhubClient({ apiKey: "test-key" }).companyNews("VOO", RANGE);

    expect(result).toEqual({
      ok: true,
      items: [
        {
          headline: "Vanguard S&P 500 ETF (VOO) draws record inflows in November",
          summary:
            "Investors poured money into the Vanguard S&P 500 ETF this month as large-cap stocks hit new highs.",
          url: expect.stringMatching(/^https:\/\/finnhub\.io\/api\/news\?id=8c1d/),
          source: "Yahoo",
          publishedAt: new Date("2026-11-28T18:00:00Z"),
        },
        {
          headline: "Low-cost index funds keep gaining share from active managers",
          summary: "",
          url: expect.stringMatching(/^https:\/\/finnhub\.io\/api\/news\?id=1a2b/),
          source: "MarketWatch",
          publishedAt: new Date("2026-11-27T18:00:00Z"),
        },
      ],
    });
  });

  it.each([
    ["HTTP 401", finnhubInvalidKey, "HTTP 401"],
    ["HTTP 429", finnhubRateLimited, "HTTP 429"],
  ] as const)("reports %s", async (_label, handler, error) => {
    server.use(handler);

    expect(
      await createFinnhubClient({ apiKey: "bad" }).companyNews("VOO", RANGE),
    ).toEqual({ ok: false, error });
  });

  it("reports an unexpected body and a network failure", async () => {
    server.use(http.get(FINNHUB_COMPANY_NEWS_URL, () => HttpResponse.json({ nope: true })));
    expect(await createFinnhubClient({ apiKey: "k" }).companyNews("VOO", RANGE)).toEqual({
      ok: false,
      error: "unexpected response",
    });

    server.use(http.get(FINNHUB_COMPANY_NEWS_URL, () => HttpResponse.error()));
    expect(await createFinnhubClient({ apiKey: "k" }).companyNews("VOO", RANGE)).toMatchObject({
      ok: false,
    });
  });
});
