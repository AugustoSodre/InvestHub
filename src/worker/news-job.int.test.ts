import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { createAccount } from "@/features/accounts/accounts";
import { addAsset } from "@/features/catalog/catalog";
import { recordBuy } from "@/features/ledger/ledger";
import { googleNewsFromFixtures } from "@/integrations/google-news/fixtures/handlers";
import { brNewsFeedsFromFixtures } from "@/integrations/rss/fixtures/handlers";
import { SEEDED_USER_ID } from "@/shared/current-user";
import { accounts, assets, ledgerEvents, newsItemAssets, newsItems } from "@/shared/db/schema";
import { testDatabaseUrl, testDb } from "../../test/db";
import { server } from "../../test/msw/server";
import { NEWS_INGESTION_CRON, NEWS_INGESTION_JOB, newsIngestionJob } from "./news-job";
import { startWorker, type Worker } from "./worker";

const db = testDb();
let worker: Worker | undefined;

afterEach(async () => {
  await worker?.stop();
  worker = undefined;
  await db.delete(newsItemAssets);
  await db.delete(newsItems);
  await db.delete(ledgerEvents);
  await db.delete(accounts);
  await db.delete(assets);
});

async function holdPetr4() {
  const account = await createAccount(db, SEEDED_USER_ID, {
    name: "XP",
    institution: "XP Investimentos",
    country: "BR",
    currency: "BRL",
  });
  const asset = await addAsset(db, { type: "BR_STOCK", ticker: "PETR4", name: "Petrobras" });
  if (!account.ok || !asset.ok) throw new Error("Setup failed.");
  const buy = await recordBuy(
    db,
    SEEDED_USER_ID,
    {
      accountId: account.account.id,
      assetId: asset.asset.id,
      date: "2026-11-02",
      quantity: "1",
      unitPrice: "10",
    },
    { today: "2026-11-28" },
  );
  if (!buy.ok) throw new Error("Setup failed.");
}

async function start(config: { demoMode: boolean }, logs: string[] = []) {
  worker = await startWorker({
    connectionString: testDatabaseUrl(),
    log: () => {},
    jobs: [
      newsIngestionJob({ db, ...config, finnhubApiKey: undefined, log: (l) => logs.push(l) }),
    ],
  });
  return worker;
}

async function runToCompletion(w: Worker) {
  const id = await w.boss.send(NEWS_INGESTION_JOB, {});
  let state: string | undefined;
  for (let attempt = 0; attempt < 150 && state !== "completed" && state !== "failed"; attempt++) {
    state = (await w.boss.getJobById(NEWS_INGESTION_JOB, id!))?.state;
    if (state !== "completed") await sleep(100);
  }
  return state;
}

describe("news ingestion job", () => {
  it("is scheduled every 2 hours in Brasília time", async () => {
    const w = await start({ demoMode: false });

    const [created] = await w.boss.getSchedules(NEWS_INGESTION_JOB);

    expect(NEWS_INGESTION_CRON).toBe("0 */2 * * *");
    expect(created?.cron).toBe(NEWS_INGESTION_CRON);
    expect(created?.timezone).toBe("America/Sao_Paulo");
    await w.boss.unschedule(NEWS_INGESTION_JOB);
  });

  it("ingests news for the holdings when it runs", async () => {
    await holdPetr4();
    server.use(...brNewsFeedsFromFixtures, googleNewsFromFixtures);
    const w = await start({ demoMode: false });

    expect(await runToCompletion(w)).toBe("completed");

    expect((await db.select().from(newsItems)).length).toBeGreaterThan(0);
    await w.boss.unschedule(NEWS_INGESTION_JOB);
  });

  it("fetches no live feed in demo mode", async () => {
    await holdPetr4();
    // No handlers: any request would fail the job.
    const logs: string[] = [];
    const w = await start({ demoMode: true }, logs);

    expect(await runToCompletion(w)).toBe("completed");

    expect(await db.select().from(newsItems)).toEqual([]);
    expect(logs).toContainEqual(expect.stringMatching(/demo mode/i));
    await w.boss.unschedule(NEWS_INGESTION_JOB);
  });
});
