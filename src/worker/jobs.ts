import type { PgBoss, WorkHandler } from "pg-boss";
import { schedule } from "./schedule";

/** Placeholder job proving the worker wiring. Real jobs call feature-module domain functions. */
export const NOOP_JOB = "noop";

export type JobDefinition = {
  name: string;
  handler: WorkHandler<unknown>;
  /** When set, the job also runs on this cron (Brasília time). */
  cron?: string;
};

export const jobs: JobDefinition[] = [
  {
    name: NOOP_JOB,
    handler: async () => {},
  },
];

/**
 * Creates each job's queue, attaches its handler and schedules the ones with a
 * cron. Returns the registered job names.
 */
export async function registerJobs(boss: PgBoss, jobs: JobDefinition[]): Promise<string[]> {
  for (const job of jobs) {
    await boss.createQueue(job.name);
    await boss.work(job.name, job.handler);
    if (job.cron) await schedule(boss, job.name, job.cron);
  }
  return jobs.map((job) => job.name);
}
