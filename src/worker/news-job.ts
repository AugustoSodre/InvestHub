// Thin adapter: the job reads its config and calls the research module.
import { newsSources } from "@/features/research/news-sources";
import { ingestNews } from "@/features/research/news";
import { currentUserId } from "@/shared/current-user";
import type { Database } from "@/shared/db/client";
import type { JobDefinition } from "./jobs";

export const NEWS_INGESTION_JOB = "news-ingestion";

/** Every 2 hours, on the hour (Brasília time, set by schedule()). */
export const NEWS_INGESTION_CRON = "0 */2 * * *";

export type NewsIngestionJobConfig = {
  db: Database;
  /** Public demo: Google News and Finnhub terms forbid it, so nothing live is fetched (ADR 0004). */
  demoMode: boolean;
  finnhubApiKey: string | undefined;
  log?: (line: string) => void;
};

/** Collects news for the user's holdings from every source. */
export function newsIngestionJob({
  db,
  demoMode,
  finnhubApiKey,
  log = console.log,
}: NewsIngestionJobConfig): JobDefinition {
  return {
    name: NEWS_INGESTION_JOB,
    cron: NEWS_INGESTION_CRON,
    handler: async () => {
      if (demoMode) {
        log("[news] Demo mode: skipping live news feeds.");
        return;
      }
      await ingestNews(db, {
        userId: currentUserId(),
        sources: newsSources({ finnhubApiKey }),
        log,
      });
    },
  };
}
