import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../../../test/msw/server";
import {
  YAHOO_CHART_PATTERN,
  yahooChartBody,
  yahooChartFromFixtures,
  yahooChartRateLimited,
  yahooChartServerError,
  yahooDailyHistory,
} from "./fixtures/handlers";
import { createYahooClient } from "./yahoo";

const NOW = new Date("2026-11-25T22:00:00Z");

function plainCloses(result: Awaited<ReturnType<ReturnType<typeof createYahooClient>["dailyCloses"]>>) {
  if (!result.ok) return result;
  return result.closes.map(({ time, close }) => [time.toISOString(), close.toFixed()]);
}

describe("yahoo quote", () => {
  it("reads the latest price, currency and market time from the chart", async () => {
    server.use(yahooChartFromFixtures);

    const result = await createYahooClient().quote("PETR4.SA", { now: NOW });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.quote.symbol).toBe("PETR4.SA");
    expect(result.quote.price.toFixed()).toBe("38");
    expect(result.quote.currency).toBe("BRL");
    expect(result.quote.marketTime.toISOString()).toBe("2026-11-24T20:07:00.000Z");
  });

  it("rounds float noise to the price's decimal places", async () => {
    server.use(
      http.get(YAHOO_CHART_PATTERN, () =>
        HttpResponse.json(
          yahooChartBody("PETR4.SA", [], { price: 37.290000915527344, time: 1795550820 }),
        ),
      ),
    );

    const result = await createYahooClient().quote("PETR4.SA", { now: NOW });

    expect(result.ok && result.quote.price.toFixed()).toBe("37.29");
  });

  it("reports HTTP 429 as rateLimited", async () => {
    server.use(yahooChartRateLimited);

    expect(await createYahooClient().quote("PETR4.SA", { now: NOW })).toEqual({
      ok: false,
      error: "rateLimited",
    });
  });

  it("reports a 5xx as unavailable", async () => {
    server.use(yahooChartServerError);

    expect(await createYahooClient().quote("PETR4.SA", { now: NOW })).toEqual({
      ok: false,
      error: "unavailable",
    });
  });

  it("reports an unknown symbol as notFound", async () => {
    server.use(yahooChartFromFixtures);

    expect(await createYahooClient().quote("XXXX4.SA", { now: NOW })).toEqual({
      ok: false,
      error: "notFound",
    });
  });

  it("reports a body that fails validation as unavailable", async () => {
    server.use(
      http.get(YAHOO_CHART_PATTERN, () =>
        HttpResponse.json({ chart: { result: [{ meta: {} }], error: null } }),
      ),
    );

    expect(await createYahooClient().quote("PETR4.SA", { now: NOW })).toEqual({
      ok: false,
      error: "unavailable",
    });
  });
});

describe("yahoo dailyCloses", () => {
  it("returns each session's close, rounded to the price's decimal places", async () => {
    server.use(yahooChartFromFixtures);

    const result = await createYahooClient().dailyCloses("PETR4.SA", {
      from: new Date("2026-11-18T03:00:00Z"),
      to: NOW,
    });

    expect(result.ok && result.currency).toBe("BRL");
    expect(plainCloses(result)).toEqual([
      ["2026-11-18T13:00:00.000Z", "36.89"],
      ["2026-11-19T13:00:00.000Z", "37.29"],
      ["2026-11-23T13:00:00.000Z", "37.58"],
      ["2026-11-24T13:00:00.000Z", "38"],
    ]);
  });

  it("asks for daily bars over the requested range", async () => {
    const requests: URL[] = [];
    server.use(yahooDailyHistory("2026-11-02", "2026-11-06", () => 10, requests));

    const result = await createYahooClient().dailyCloses("VALE3.SA", {
      from: new Date("2026-11-02T03:00:00Z"),
      to: new Date("2026-11-07T03:00:00Z"),
    });

    expect(plainCloses(result)).toHaveLength(5);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.pathname).toBe("/v8/finance/chart/VALE3.SA");
    expect(requests[0]!.searchParams.get("interval")).toBe("1d");
    expect(requests[0]!.searchParams.get("period1")).toBe(
      String(Date.parse("2026-11-02T03:00:00Z") / 1000),
    );
    expect(requests[0]!.searchParams.get("period2")).toBe(
      String(Date.parse("2026-11-07T03:00:00Z") / 1000),
    );
  });

  it("skips sessions without a close", async () => {
    server.use(
      http.get(YAHOO_CHART_PATTERN, () =>
        HttpResponse.json(
          yahooChartBody("PETR4.SA", [
            { timestamp: 1795006800, close: 36.88999938964844 },
            { timestamp: 1795093200, close: null },
          ]),
        ),
      ),
    );

    const result = await createYahooClient().dailyCloses("PETR4.SA", {
      from: new Date("2026-11-18T03:00:00Z"),
      to: NOW,
    });

    expect(plainCloses(result)).toEqual([["2026-11-18T13:00:00.000Z", "36.89"]]);
  });

  it("reports failures as error codes", async () => {
    server.use(yahooChartRateLimited);

    expect(
      await createYahooClient().dailyCloses("PETR4.SA", {
        from: new Date("2026-11-18T03:00:00Z"),
        to: NOW,
      }),
    ).toEqual({ ok: false, error: "rateLimited" });
  });
});
