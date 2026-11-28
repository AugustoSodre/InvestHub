import type { PgBoss, WorkHandler } from "pg-boss";
import {
  brapiPriceProvider,
  yahooPriceProvider,
} from "@/features/valuation/price-provider";
import { refreshPrices } from "@/features/valuation/valuation";
import { createBrapiClient } from "@/integrations/brapi/brapi";
import { createYahooClient } from "@/integrations/yahoo/yahoo";
import type { Database } from "@/shared/db/client";
import { schedule } from "./schedule";

/** Placeholder job proving the worker wiring. */
export const NOOP_JOB = "noop";

/** End-of-day price snapshot of every held B3 asset, plus history backfill. */
export const SNAPSHOT_PRICES_JOB = "snapshot-prices";

/** Weekdays at 19:00 in São Paulo: the B3 session (closing call included) is over by 18:00. */
export const SNAPSHOT_PRICES_CRON = "0 19 * * 1-5";

export type JobDefinition = {
  name: string;
  handler: WorkHandler<unknown>;
  /** Cron in São Paulo time; registerJobs schedules it through schedule(). */
  cron?: string;
};

export const noopJob: JobDefinition = {
  name: NOOP_JOB,
  handler: async () => {},
};

export type JobDependencies = {
  db: Database;
  /** From serverEnv(); brapi answers a few tickers without one. */
  brapiToken: string | undefined;
  log: (line: string) => void;
};

/** Every job the worker runs. Jobs are thin: they call feature-module domain functions. */
export function appJobs({ db, brapiToken, log }: JobDependencies): JobDefinition[] {
  return [
    noopJob,
    {
      name: SNAPSHOT_PRICES_JOB,
      cron: SNAPSHOT_PRICES_CRON,
      handler: async () => {
        const providers = {
          brapi: brapiPriceProvider(createBrapiClient({ token: brapiToken })),
          yahoo: yahooPriceProvider(createYahooClient()),
        };
        const { priced, failed, backfilled } = await refreshPrices(db, providers, {
          now: new Date(),
          log,
        });
        log(
          `[prices] Snapshot done: ${priced.length} priced, ${failed.length} failed, ${backfilled.length} backfilled.`,
        );
      },
    },
  ];
}

/** Creates each job's queue, attaches its handler and schedules it. Returns the registered job names. */
export async function registerJobs(boss: PgBoss, jobs: JobDefinition[]): Promise<string[]> {
  for (const job of jobs) {
    await boss.createQueue(job.name);
    await boss.work(job.name, job.handler);
    if (job.cron) await schedule(boss, job.name, job.cron);
  }
  return jobs.map((job) => job.name);
}
