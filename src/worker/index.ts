// Entry point for `pnpm worker`: a plain Node process next to the Next.js app.
import { createDb } from "@/shared/db/client";
import { serverEnv } from "@/shared/env";
import { jobs } from "./jobs";
import { newsIngestionJob } from "./news-job";
import { startWorker } from "./worker";

const env = serverEnv();
const database = createDb(env.databaseUrl);
const worker = await startWorker({
  connectionString: env.databaseUrl,
  jobs: [
    ...jobs,
    newsIngestionJob({
      db: database.db,
      demoMode: env.demoMode,
      finnhubApiKey: env.finnhubApiKey,
    }),
  ],
});
console.log("Worker started. Press Ctrl+C to stop.");

let stopping = false;
async function shutdown(signal: NodeJS.Signals) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received, stopping worker...`);
  try {
    await worker.stop();
    await database.close();
    console.log("Worker stopped.");
    process.exit(0);
  } catch (error) {
    console.error("Worker failed to stop cleanly", error);
    process.exit(1);
  }
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
