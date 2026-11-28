import { asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { createAccount, type Account } from "@/features/accounts/accounts";
import { addAsset } from "@/features/catalog/catalog";
import { recordBuy } from "@/features/ledger/ledger";
import { finnhubFromFixtures } from "@/integrations/finnhub/fixtures/handlers";
import { googleNewsDown, googleNewsFromFixtures } from "@/integrations/google-news/fixtures/handlers";
import { brNewsFeedsFromFixtures, feedDown } from "@/integrations/rss/fixtures/handlers";
import { SEEDED_USER_ID } from "@/shared/current-user";
import {
  accounts,
  assets,
  ledgerEvents,
  newsItemAssets,
  newsItems,
} from "@/shared/db/schema";
import { testDb } from "../../../test/db";
import { server } from "../../../test/msw/server";
import { newsSources } from "./news-sources";
import { ingestNews, listNews } from "./news";

const db = testDb();
const userId = SEEDED_USER_ID;
const NOW = new Date("2026-11-28T12:00:00Z");

const PETROBRAS_STORY = "Por que Petrobras caiu mais de 2% e pressionou o Ibovespa nesta sexta?";
const PETR4_AND_VALE3_STORY =
  "Ibovespa fecha em queda com Petrobras (PETR4) e Vale (VALE3) no vermelho";

afterEach(async () => {
  await db.delete(newsItemAssets);
  await db.delete(newsItems);
  await db.delete(ledgerEvents);
  await db.delete(accounts);
  await db.delete(assets);
});

let account: Account | undefined;

/** Buys one unit of the asset, so the user holds it. */
async function hold(assetId: string) {
  if (!account) {
    const created = await createAccount(db, userId, {
      name: "XP",
      institution: "XP Investimentos",
      country: "BR",
      currency: "BRL",
    });
    if (!created.ok) throw new Error("Could not create account.");
    account = created.account;
  }
  const result = await recordBuy(
    db,
    userId,
    { accountId: account.id, assetId, date: "2026-11-02", quantity: "1", unitPrice: "10" },
    { today: "2026-11-28" },
  );
  if (!result.ok) throw new Error("Could not record buy.");
}

afterEach(() => {
  account = undefined;
});

async function holdB3(ticker: string, name: string): Promise<string> {
  const result = await addAsset(db, { type: "BR_STOCK", ticker, name });
  if (!result.ok) throw new Error(`Could not add ${ticker}.`);
  await hold(result.asset.id);
  return result.asset.id;
}

/** US assets are not addable through the catalog yet (later slice), so insert directly. */
async function holdVoo(): Promise<string> {
  const [voo] = await db
    .insert(assets)
    .values({
      type: "US_ETF",
      naturalKey: "VOO@NYSEARCA",
      name: "Vanguard S&P 500 ETF",
      currency: "USD",
      priceSource: "yahoo",
    })
    .returning();
  await hold(voo!.id);
  return voo!.id;
}

function allFixtures(finnhubSymbols: string[] = []) {
  server.use(...brNewsFeedsFromFixtures, googleNewsFromFixtures, finnhubFromFixtures(finnhubSymbols));
}

async function ingest(now = NOW) {
  const logs: string[] = [];
  const report = await ingestNews(db, {
    userId,
    sources: newsSources({ finnhubApiKey: "test-key" }),
    now,
    log: (line) => logs.push(line),
  });
  return { report, logs };
}

/** Every stored item with the natural keys it is tagged to. */
async function stored() {
  const items = await db.select().from(newsItems).orderBy(asc(newsItems.title));
  const tags = await db
    .select({ newsItemId: newsItemAssets.newsItemId, naturalKey: assets.naturalKey })
    .from(newsItemAssets)
    .innerJoin(assets, eq(newsItemAssets.assetId, assets.id))
    .orderBy(asc(assets.naturalKey));
  return items.map((item) => ({
    ...item,
    tags: tags.filter((t) => t.newsItemId === item.id).map((t) => t.naturalKey),
  }));
}

describe("ingestNews", () => {
  it("stores a story found in Google News and InfoMoney once, tagged PETR4@B3", async () => {
    await holdB3("PETR4", "PETROLEO BRASILEIRO S.A. PETROBRAS");
    allFixtures();

    await ingest();

    const petrobras = (await stored()).filter((item) => item.title === PETROBRAS_STORY);
    expect(petrobras).toHaveLength(1);
    expect(petrobras[0]).toMatchObject({
      tags: ["PETR4@B3"],
      // The publisher's own link wins over Google's redirect, without tracking parameters.
      url: "https://www.infomoney.com.br/mercados/por-que-petrobras-caiu-mais-de-2-e-pressionou-o-ibovespa-nesta-sexta/",
      source: "InfoMoney",
    });
  });

  it("tags a story that mentions PETR4 and VALE3 to both", async () => {
    await holdB3("PETR4", "PETROLEO BRASILEIRO S.A. PETROBRAS");
    await holdB3("VALE3", "VALE3");
    allFixtures();

    await ingest();

    const story = (await stored()).find((item) => item.title === PETR4_AND_VALE3_STORY);
    expect(story?.tags).toEqual(["PETR4@B3", "VALE3@B3"]);
  });

  it("queries Finnhub company news for a held VOO and tags the results", async () => {
    await holdB3("PETR4", "PETROLEO BRASILEIRO S.A. PETROBRAS");
    await holdVoo();
    const symbols: string[] = [];
    allFixtures(symbols);

    await ingest();

    // Only US assets go to Finnhub.
    expect(symbols).toEqual(["VOO"]);
    const fromFinnhub = (await stored()).filter((item) => item.tags.includes("VOO@NYSEARCA"));
    expect(fromFinnhub.map((item) => [item.title, item.source])).toEqual([
      ["Low-cost index funds keep gaining share from active managers", "MarketWatch"],
      ["Vanguard S&P 500 ETF (VOO) draws record inflows in November", "Yahoo"],
    ]);
  });

  it("stores only a headline, a snippet of at most 300 characters, the source and the link", async () => {
    await holdB3("PETR4", "PETROLEO BRASILEIRO S.A. PETROBRAS");
    await holdB3("VALE3", "VALE3");
    allFixtures();

    await ingest();

    const items = await stored();
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.snippet.length).toBeLessThanOrEqual(300);
      expect(item.snippet).not.toMatch(/<|Full article text/);
    }
    const story = items.find((item) => item.title === PETR4_AND_VALE3_STORY);
    expect(story?.snippet.endsWith("…")).toBe(true);
    expect(items.find((i) => i.title === PETROBRAS_STORY)?.snippet).toBe(
      "As ações da Petrobras (PETR4) recuaram com a queda do petróleo no exterior e pesaram sobre o índice – entenda o movimento […]",
    );
  });

  it("leaves out feed stories about assets the user does not hold", async () => {
    await holdB3("PETR4", "PETROLEO BRASILEIRO S.A. PETROBRAS");
    allFixtures();

    await ingest();

    const titles = (await stored()).map((item) => item.title);
    expect(titles.some((title) => title.startsWith("Bolsonaro"))).toBe(false);
    expect(titles.some((title) => title.startsWith("Copom"))).toBe(false);
  });

  it("still ingests the other sources when one fails, and logs the failure", async () => {
    await holdB3("PETR4", "PETROLEO BRASILEIRO S.A. PETROBRAS");
    allFixtures();
    server.use(feedDown("InfoMoney"), googleNewsDown);

    const { report, logs } = await ingest();

    const titles = (await stored()).map((item) => item.title);
    expect(titles).toEqual([
      "Petrobras (PETR4) e as ações favoritas para iniciar a semana; confira as recomendações",
    ]);
    expect(logs).toContainEqual(expect.stringMatching(/InfoMoney.*HTTP 503/));
    expect(logs).toContainEqual(expect.stringMatching(/Google News.*HTTP 503/));
    expect(report.sources.find((s) => s.name === "Money Times")?.failures).toEqual([]);
  });

  it("does not duplicate items fetched again on a later run", async () => {
    await holdB3("PETR4", "PETROLEO BRASILEIRO S.A. PETROBRAS");
    allFixtures();
    await ingest();
    const first = await stored();

    const { report } = await ingest(new Date("2026-11-28T14:00:00Z"));

    expect(report.inserted).toBe(0);
    expect(await stored()).toEqual(first);
  });

  it("tags an item already stored to an asset bought since", async () => {
    await holdB3("PETR4", "PETROLEO BRASILEIRO S.A. PETROBRAS");
    allFixtures();
    await ingest();

    await holdB3("VALE3", "VALE3");
    await ingest(new Date("2026-11-28T14:00:00Z"));

    const story = (await stored()).filter((item) => item.title === PETR4_AND_VALE3_STORY);
    expect(story).toHaveLength(1);
    expect(story[0]?.tags).toEqual(["PETR4@B3", "VALE3@B3"]);
  });

  it("logs that Finnhub is skipped when no key is set", async () => {
    await holdVoo();
    server.use(...brNewsFeedsFromFixtures, googleNewsFromFixtures);
    const logs: string[] = [];

    await ingestNews(db, {
      userId,
      sources: newsSources({ finnhubApiKey: undefined }),
      now: NOW,
      log: (line) => logs.push(line),
    });

    expect(logs).toContainEqual(expect.stringMatching(/Finnhub.*FINNHUB_API_KEY/));
  });

  it("fetches nothing when the user holds nothing", async () => {
    // No handlers: any request would fail the test.
    const { report } = await ingest();

    expect(report).toEqual({ assets: 0, inserted: 0, sources: [] });
  });
});

describe("listNews", () => {
  it("lists one asset's news, newest first, with every asset each item is tagged to", async () => {
    const petr4 = await holdB3("PETR4", "PETROLEO BRASILEIRO S.A. PETROBRAS");
    await holdB3("VALE3", "VALE3");
    allFixtures();
    await ingest();

    const news = await listNews(db, { assetId: petr4 });

    expect(news.map((item) => item.title)).toEqual([
      "Petrobras (PETR4) e as ações favoritas para iniciar a semana; confira as recomendações",
      PETROBRAS_STORY,
      PETR4_AND_VALE3_STORY,
      "Petrobras aprova novo plano de investimentos de US$ 110 bilhões até 2031",
    ]);
    expect(news[2]).toMatchObject({
      source: "InfoMoney",
      url: "https://www.infomoney.com.br/mercados/ibovespa-fecha-em-queda-com-petrobras-e-vale-no-vermelho/",
      publishedAt: new Date("2026-11-27T18:15:00Z"),
      assets: [
        { id: petr4, naturalKey: "PETR4@B3" },
        { id: expect.any(String), naturalKey: "VALE3@B3" },
      ],
    });
  });

  it("lists every stored item for the global feed, up to the limit", async () => {
    await holdB3("PETR4", "PETROLEO BRASILEIRO S.A. PETROBRAS");
    await holdVoo();
    allFixtures();
    await ingest();

    const all = await listNews(db);
    const two = await listNews(db, { limit: 2 });

    expect(all).toHaveLength(6);
    expect(two.map((item) => item.title)).toEqual(all.slice(0, 2).map((item) => item.title));
  });

  it("returns nothing for an id that is not a uuid", async () => {
    expect(await listNews(db, { assetId: "not-a-uuid" })).toEqual([]);
  });
});
