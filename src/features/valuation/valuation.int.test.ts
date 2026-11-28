import { and, asc, eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { createAccount, type Account } from "@/features/accounts/accounts";
import { addAsset, type Asset } from "@/features/catalog/catalog";
import { listPositions, recordBuy } from "@/features/ledger/ledger";
import { createBrapiClient } from "@/integrations/brapi/brapi";
import {
  BRAPI_QUOTE_URL,
  brapiQuoteBody,
  brapiQuoteFromFixtures,
  brapiQuoteRateLimited,
  brapiQuoteServerError,
} from "@/integrations/brapi/fixtures/handlers";
import {
  weekdayBars,
  yahooChartFromFixtures,
  yahooChartServerError,
  yahooDailyHistory,
} from "@/integrations/yahoo/fixtures/handlers";
import { createYahooClient } from "@/integrations/yahoo/yahoo";
import { SEEDED_USER_ID } from "@/shared/current-user";
import { toDecimal } from "@/shared/decimal";
import {
  accounts,
  assetPriceStatus,
  assets,
  ledgerEvents,
  priceSnapshots,
  throttles,
} from "@/shared/db/schema";
import { server } from "../../../test/msw/server";
import { testDb } from "../../../test/db";
import { brapiPriceProvider, yahooPriceProvider } from "./price-provider";
import {
  latestPrices,
  refreshPrices,
  requestPriceRefresh,
  valuePositions,
  type PriceProviders,
} from "./valuation";

const db = testDb();
const userId = SEEDED_USER_ID;

/** 19:00 in São Paulo on Wednesday 2026-11-25, when the daily job runs. */
const JOB_TIME = new Date("2026-11-25T22:00:00Z");

afterEach(async () => {
  await db.delete(throttles);
  await db.delete(assetPriceStatus);
  await db.delete(priceSnapshots);
  await db.delete(ledgerEvents);
  await db.delete(accounts);
  await db.delete(assets);
});

function providers(now: Date = JOB_TIME): PriceProviders {
  return {
    brapi: brapiPriceProvider(createBrapiClient({})),
    yahoo: yahooPriceProvider(createYahooClient(), { now: () => now }),
  };
}

let xp: Account | undefined;
async function account(): Promise<Account> {
  if (xp && (await db.select().from(accounts).where(eq(accounts.id, xp.id))).length) return xp;
  const result = await createAccount(db, userId, {
    name: "XP",
    institution: "XP Investimentos",
    country: "BR",
    currency: "BRL",
  });
  if (!result.ok) throw new Error("Could not create the account.");
  xp = result.account;
  return xp;
}

/** Adds the asset to the catalog and buys it. */
async function holding(
  ticker: string,
  { date = "2026-11-24", quantity = "100", unitPrice = "32.066", priceSource = "" } = {},
): Promise<Asset> {
  const added = await addAsset(db, { type: "BR_STOCK", ticker, priceSource });
  if (!added.ok) throw new Error(`Could not add ${ticker}.`);
  const bought = await recordBuy(
    db,
    userId,
    {
      accountId: (await account()).id,
      assetId: added.asset.id,
      date,
      quantity,
      unitPrice,
      fees: "0",
    },
    { today: "2026-11-25" },
  );
  if (!bought.ok) throw new Error(`Could not buy ${ticker}.`);
  return added.asset;
}

async function snapshots(asset: Asset) {
  const rows = await db
    .select()
    .from(priceSnapshots)
    .where(eq(priceSnapshots.assetId, asset.id))
    .orderBy(asc(priceSnapshots.date));
  return rows.map((row) => ({
    date: row.date,
    close: toDecimal(row.close).toFixed(),
    currency: row.currency,
    source: row.source,
  }));
}

async function snapshotOn(asset: Asset, date: string) {
  return (await snapshots(asset)).find((row) => row.date === date);
}

/** Counts every request that reaches brapi or Yahoo, whatever handler answers it. */
function countRequests() {
  const urls: string[] = [];
  const listener = ({ request }: { request: Request }) => {
    urls.push(request.url);
  };
  server.events.on("request:start", listener);
  return {
    urls,
    stop: () => server.events.removeListener("request:start", listener),
  };
}

describe("refreshPrices", () => {
  it("stores the latest close from brapi with its trading day, currency and source", async () => {
    const petr4 = await holding("PETR4");
    server.use(brapiQuoteFromFixtures, yahooChartFromFixtures);

    const summary = await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });

    expect(await snapshotOn(petr4, "2026-11-24")).toEqual({
      date: "2026-11-24",
      close: "38",
      currency: "BRL",
      source: "brapi",
    });
    expect(summary.priced).toEqual([{ naturalKey: "PETR4@B3", source: "brapi", date: "2026-11-24" }]);
    expect(summary.failed).toEqual([]);
  });

  it.each([
    ["HTTP 429", brapiQuoteRateLimited, "rateLimited"],
    ["a 5xx", brapiQuoteServerError, "unavailable"],
  ])("falls back to Yahoo when brapi returns %s, stores source=yahoo and logs it", async (_, brapiHandler, code) => {
    const petr4 = await holding("PETR4");
    server.use(brapiHandler, yahooChartFromFixtures);
    const logs: string[] = [];

    const summary = await refreshPrices(db, providers(), {
      now: JOB_TIME,
      log: (line) => logs.push(line),
    });

    expect(await snapshotOn(petr4, "2026-11-24")).toEqual({
      date: "2026-11-24",
      close: "38",
      currency: "BRL",
      source: "yahoo",
    });
    expect(summary.priced).toEqual([{ naturalKey: "PETR4@B3", source: "yahoo", date: "2026-11-24" }]);
    expect(logs).toContainEqual(
      expect.stringMatching(new RegExp(`PETR4@B3.*brapi.*${code}.*falling back to yahoo`)),
    );
  });

  it("keeps the previous snapshot when both providers fail, flags it stale and prices the other assets", async () => {
    const petr4 = await holding("PETR4");
    const vale3 = await holding("VALE3", { unitPrice: "60" });
    // Tuesday: brapi prices PETR4 at 37.58.
    const tuesday = new Date("2026-11-24T22:00:00Z");
    server.use(
      http.get(BRAPI_QUOTE_URL, ({ params }) =>
        HttpResponse.json(
          brapiQuoteBody(String(params.ticker), 37.58, "2026-11-24T20:07:00.000Z"),
        ),
      ),
      yahooChartServerError,
    );
    await refreshPrices(db, providers(tuesday), { now: tuesday, log: () => {} });

    // Wednesday: brapi fails for PETR4 only, Yahoo fails for everything.
    server.use(
      http.get(BRAPI_QUOTE_URL, ({ params }) =>
        params.ticker === "PETR4"
          ? new HttpResponse("Bad Gateway", { status: 502 })
          : HttpResponse.json(brapiQuoteBody("VALE3", 61.2, "2026-11-25T20:07:00.000Z")),
      ),
      yahooChartServerError,
    );
    const logs: string[] = [];
    const summary = await refreshPrices(db, providers(), {
      now: JOB_TIME,
      log: (line) => logs.push(line),
    });

    expect(summary.failed).toEqual([
      { naturalKey: "PETR4@B3", errors: ["brapi:unavailable", "yahoo:unavailable"] },
    ]);
    expect(summary.priced).toEqual([{ naturalKey: "VALE3@B3", source: "brapi", date: "2026-11-25" }]);
    expect(await snapshots(petr4)).toEqual([
      { date: "2026-11-24", close: "37.58", currency: "BRL", source: "brapi" },
    ]);
    expect(await snapshotOn(vale3, "2026-11-25")).toMatchObject({ close: "61.2", source: "brapi" });
    expect(logs).toContainEqual(expect.stringMatching(/PETR4@B3.*keeping the previous snapshot/));

    const prices = await latestPrices(db, [petr4.id, vale3.id], { today: "2026-11-25" });
    expect(prices.get(petr4.id)).toMatchObject({ date: "2026-11-24", stale: true });
    expect(prices.get(vale3.id)).toMatchObject({ date: "2026-11-25", stale: false });
  });

  it("clears the stale flag once a later refresh prices the asset again", async () => {
    const petr4 = await holding("PETR4");
    server.use(brapiQuoteServerError, yahooChartServerError);
    await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });

    server.use(brapiQuoteFromFixtures);
    await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });

    const prices = await latestPrices(db, [petr4.id], { today: "2026-11-25" });
    expect(prices.get(petr4.id)).toMatchObject({ date: "2026-11-24", stale: false });
  });

  it("keeps one row per asset per date when it runs twice on the same day (upsert)", async () => {
    const petr4 = await holding("PETR4");
    server.use(
      http.get(BRAPI_QUOTE_URL, () =>
        HttpResponse.json(brapiQuoteBody("PETR4", 37.9, "2026-11-25T17:00:00.000Z")),
      ),
      yahooChartFromFixtures,
    );
    await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });

    server.use(
      http.get(BRAPI_QUOTE_URL, () =>
        HttpResponse.json(brapiQuoteBody("PETR4", 38.15, "2026-11-25T20:07:00.000Z")),
      ),
    );
    await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });

    const rows = await db
      .select()
      .from(priceSnapshots)
      .where(and(eq(priceSnapshots.assetId, petr4.id), eq(priceSnapshots.date, "2026-11-25")));
    expect(rows).toHaveLength(1);
    expect(toDecimal(rows[0]!.close).toFixed()).toBe("38.15");
  });

  it("asks Yahoo first for an asset whose price source is Yahoo", async () => {
    const petr4 = await holding("PETR4", { priceSource: "yahoo" });
    server.use(yahooChartFromFixtures);
    const requests = countRequests();

    await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });
    requests.stop();

    expect(await snapshotOn(petr4, "2026-11-24")).toMatchObject({ source: "yahoo" });
    expect(requests.urls.some((url) => url.includes("brapi.dev"))).toBe(false);
  });

  it("stores two years of daily closes from Yahoo for an asset first bought two years ago", async () => {
    const petr4 = await holding("PETR4", { date: "2024-11-25" });
    const history: URL[] = [];
    server.use(
      brapiQuoteFromFixtures,
      yahooDailyHistory("2024-11-25", "2026-11-24", () => 30.5, history),
    );

    const summary = await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });

    const rows = await snapshots(petr4);
    const expectedDays = weekdayBars("2024-11-25", "2026-11-24", () => 0).length;
    expect(rows).toHaveLength(expectedDays);
    expect(rows[0]).toEqual({ date: "2024-11-25", close: "30.5", currency: "BRL", source: "yahoo" });
    expect(rows.filter((row) => row.source === "yahoo")).toHaveLength(expectedDays - 1);
    // The day-one snapshot from brapi is kept, not overwritten by history.
    expect(rows.at(-1)).toEqual({ date: "2026-11-24", close: "38", currency: "BRL", source: "brapi" });
    expect(history).toHaveLength(1);
    expect(history[0]!.pathname).toBe("/v8/finance/chart/PETR4.SA");
    expect(history[0]!.searchParams.get("period1")).toBe(
      String(Date.parse("2024-11-25T03:00:00Z") / 1000),
    );
    expect(history[0]!.searchParams.get("period2")).toBe(
      String(Date.parse("2026-11-25T03:00:00Z") / 1000),
    );
    expect(summary.backfilled).toEqual([{ naturalKey: "PETR4@B3", days: expectedDays - 1 }]);
  });

  it("does not ask for the same history twice", async () => {
    await holding("PETR4", { date: "2026-11-02" });
    const history: URL[] = [];
    server.use(brapiQuoteFromFixtures, yahooDailyHistory("2026-11-02", "2026-11-24", () => 30, history));

    await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });
    await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });

    expect(history).toHaveLength(1);
  });

  it("backfills again from an earlier buy recorded later", async () => {
    const petr4 = await holding("PETR4", { date: "2026-11-16" });
    const history: URL[] = [];
    server.use(brapiQuoteFromFixtures, yahooDailyHistory("2026-11-02", "2026-11-24", () => 30, history));
    await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });
    await recordBuy(
      db,
      userId,
      {
        accountId: (await account()).id,
        assetId: petr4.id,
        date: "2026-11-02",
        quantity: "1",
        unitPrice: "30",
      },
      { today: "2026-11-25" },
    );

    await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });

    expect(history).toHaveLength(2);
    expect((await snapshots(petr4))[0]?.date).toBe("2026-11-02");
  });

  it("does nothing when nothing is held", async () => {
    await addAsset(db, { type: "BR_STOCK", ticker: "PETR4" });
    const requests = countRequests();

    const summary = await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });
    requests.stop();

    expect(summary).toEqual({ priced: [], failed: [], backfilled: [] });
    expect(requests.urls).toEqual([]);
  });
});

describe("requestPriceRefresh", () => {
  it("throttles a second click within 60 s without calling any provider", async () => {
    await holding("PETR4");
    server.use(brapiQuoteFromFixtures, yahooChartFromFixtures);

    const first = await requestPriceRefresh(db, providers(), { now: JOB_TIME, log: () => {} });
    const requests = countRequests();
    const second = await requestPriceRefresh(db, providers(), {
      now: new Date(JOB_TIME.getTime() + 45_000),
      log: () => {},
    });
    requests.stop();

    expect(first.status).toBe("refreshed");
    expect(second).toEqual({ status: "throttled", retryAfterSeconds: 15 });
    expect(requests.urls).toEqual([]);
  });

  it("refreshes again once 60 s have passed", async () => {
    await holding("PETR4");
    server.use(brapiQuoteFromFixtures, yahooChartFromFixtures);
    await requestPriceRefresh(db, providers(), { now: JOB_TIME, log: () => {} });

    const later = await requestPriceRefresh(db, providers(), {
      now: new Date(JOB_TIME.getTime() + 60_000),
      log: () => {},
    });

    expect(later.status).toBe("refreshed");
  });
});

describe("latestPrices", () => {
  it("gives each asset its latest snapshot and the day it is from", async () => {
    const petr4 = await holding("PETR4");
    server.use(brapiQuoteFromFixtures, yahooChartFromFixtures);
    await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });

    const prices = await latestPrices(db, [petr4.id], { today: "2026-11-25" });

    const price = prices.get(petr4.id);
    expect(price?.close.toFixed()).toBe("38");
    expect(price).toMatchObject({ date: "2026-11-24", source: "brapi", stale: false });
  });

  it("flags a price older than the previous weekday as stale", async () => {
    const petr4 = await holding("PETR4");
    server.use(brapiQuoteFromFixtures, yahooChartFromFixtures);
    await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });

    // Thursday 2026-11-26: Tuesday's close means Wednesday's snapshot is missing.
    const prices = await latestPrices(db, [petr4.id], { today: "2026-11-26" });

    expect(prices.get(petr4.id)).toMatchObject({ date: "2026-11-24", stale: true });
  });

  it("leaves out assets without any snapshot", async () => {
    const petr4 = await holding("PETR4");

    expect((await latestPrices(db, [petr4.id], { today: "2026-11-25" })).size).toBe(0);
  });
});

describe("valuePositions", () => {
  it("values 100 PETR4 at an average of R$ 32.066 with a close of R$ 38.00", async () => {
    const petr4 = await holding("PETR4", { quantity: "100", unitPrice: "32.066" });
    server.use(brapiQuoteFromFixtures, yahooChartFromFixtures);
    await refreshPrices(db, providers(), { now: JOB_TIME, log: () => {} });

    const positions = await listPositions(db, userId);
    const prices = await latestPrices(db, [petr4.id], { today: "2026-11-25" });
    const valued = valuePositions(positions, prices);

    const [position] = valued.consolidated;
    expect(position?.price?.date).toBe("2026-11-24");
    expect(position?.valuation?.marketValue.toFixed()).toBe("3800");
    expect(position?.valuation?.unrealizedPnl.toFixed()).toBe("593.4");
    expect(position?.valuation?.unrealizedPnlPercent?.toDecimalPlaces(2).toFixed()).toBe("18.51");
    expect(valued.byAccount[0]?.positions[0]?.valuation?.marketValue.toFixed()).toBe("3800");
  });

  it("leaves a position without a price unvalued", async () => {
    await holding("PETR4");

    const valued = valuePositions(await listPositions(db, userId), new Map());

    expect(valued.consolidated[0]).toMatchObject({ price: null, valuation: null });
  });
});
