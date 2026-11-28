import { asc, desc, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { listPositions } from "@/features/ledger/ledger";
import type { Database } from "@/shared/db/client";
import { assets, newsItemAssets, newsItems } from "@/shared/db/schema";
import type { FetchedNews, NewsSource, NewsSourceResult } from "./news-sources";
import { canonicalUrl, titleKey, toSnippet } from "./news-text";
import { mentionedAssets, type NewsAsset } from "./news-terms";

/** A stored story as feeds show it: headline, snippet, source and link, never the article. */
export type NewsItem = {
  id: string;
  url: string;
  title: string;
  snippet: string;
  source: string;
  publishedAt: Date;
  /** Every asset the story is tagged to, by natural key. */
  assets: { id: string; naturalKey: string }[];
};

export type IngestNewsOptions = {
  userId: string;
  /** Read in order; see newsSources(). */
  sources: readonly NewsSource[];
  /** The run time: the date of undated stories and the end of date-ranged queries. */
  now?: Date;
  log?: (line: string) => void;
};

export type IngestNewsReport = {
  /** Held assets news was collected for. */
  assets: number;
  /** New items stored; items seen before only gain missing tags. */
  inserted: number;
  sources: { name: string; fetched: number; failures: string[] }[];
};

/** Most items a feed shows. */
export const NEWS_FEED_LIMIT = 50;

/**
 * Collects news for every asset the user holds and stores each story once,
 * tagged to every held asset it is about. A story already stored (same
 * canonical URL or near-identical headline) is not stored again, however old;
 * it only gains tags for assets it was not tagged to yet. Feed stories that name
 * no held asset are dropped. A failing source is logged and skipped; the others
 * still run.
 */
export async function ingestNews(
  db: Database,
  { userId, sources, now = new Date(), log = () => {} }: IngestNewsOptions,
): Promise<IngestNewsReport> {
  const held = await heldAssets(db, userId);
  if (held.length === 0) {
    log("[news] No holdings, nothing to fetch.");
    return { assets: 0, inserted: 0, sources: [] };
  }

  let inserted = 0;
  const reports: IngestNewsReport["sources"] = [];
  for (const source of sources) {
    let result: NewsSourceResult;
    try {
      result = await source.fetch(held, { now });
    } catch (error) {
      // A bug in one source must not stop the others either.
      result = { items: [], failures: [error instanceof Error ? error.message : String(error)] };
    }
    for (const failure of result.failures) log(`[news] ${source.name} failed: ${failure}`);
    for (const item of result.items) {
      if (await storeNews(db, item, held, now)) inserted += 1;
    }
    reports.push({ name: source.name, fetched: result.items.length, failures: result.failures });
  }

  log(`[news] Stored ${inserted} new item(s) for ${held.length} holding(s).`);
  return { assets: held.length, inserted, sources: reports };
}

/** Stores one fetched story with its tags. Returns whether a new item was created. */
async function storeNews(
  db: Database,
  item: FetchedNews,
  held: readonly NewsAsset[],
  now: Date,
): Promise<boolean> {
  const url = canonicalUrl(item.url);
  const title = item.title.replace(/\s+/g, " ").trim();
  const key = titleKey(title);
  if (!url || !key) return false;

  const snippet = toSnippet(item.summary);
  const assetIds = [...new Set([...item.aboutAssetIds, ...mentionedAssets(`${title} ${snippet}`, held)])];
  if (assetIds.length === 0) return false;

  return db.transaction(async (tx) => {
    // Either unique index (URL or title key) makes this a no-op for a known story.
    const [created] = await tx
      .insert(newsItems)
      .values({
        url,
        title,
        titleKey: key,
        snippet,
        source: item.source,
        publishedAt: item.publishedAt ?? now,
      })
      .onConflictDoNothing()
      .returning({ id: newsItems.id });
    const id =
      created?.id ??
      (
        await tx
          .select({ id: newsItems.id })
          .from(newsItems)
          .where(or(eq(newsItems.url, url), eq(newsItems.titleKey, key)))
          .limit(1)
      )[0]?.id;
    if (!id) throw new Error(`News item ${url} conflicted but was not found.`);

    await tx
      .insert(newsItemAssets)
      .values(assetIds.map((assetId) => ({ newsItemId: id, assetId })))
      .onConflictDoNothing();
    return created !== undefined;
  });
}

/** The assets the user holds now (derived from the ledger), by natural key. */
async function heldAssets(db: Database, userId: string): Promise<NewsAsset[]> {
  const { consolidated } = await listPositions(db, userId);
  if (consolidated.length === 0) return [];
  return db
    .select({ id: assets.id, type: assets.type, naturalKey: assets.naturalKey, name: assets.name })
    .from(assets)
    .where(
      inArray(
        assets.id,
        consolidated.map((position) => position.asset.id),
      ),
    )
    .orderBy(asc(assets.naturalKey));
}

const listNewsInput = z.object({
  assetId: z.guid().optional(),
  limit: z.number().int().min(1).max(200).default(NEWS_FEED_LIMIT),
});

/**
 * Stored news, newest first: one asset's feed when `assetId` is given,
 * otherwise the global feed. An asset id that is not a uuid finds nothing.
 */
export async function listNews(
  db: Database,
  options: { assetId?: string; limit?: number } = {},
): Promise<NewsItem[]> {
  const parsed = listNewsInput.safeParse(options);
  if (!parsed.success) return [];
  const { assetId, limit } = parsed.data;

  const rows = await db
    .select({
      id: newsItems.id,
      url: newsItems.url,
      title: newsItems.title,
      snippet: newsItems.snippet,
      source: newsItems.source,
      publishedAt: newsItems.publishedAt,
    })
    .from(newsItems)
    .where(
      assetId
        ? inArray(
            newsItems.id,
            db
              .select({ id: newsItemAssets.newsItemId })
              .from(newsItemAssets)
              .where(eq(newsItemAssets.assetId, assetId)),
          )
        : undefined,
    )
    .orderBy(desc(newsItems.publishedAt), asc(newsItems.id))
    .limit(limit);
  if (rows.length === 0) return [];

  const tags = await db
    .select({ newsItemId: newsItemAssets.newsItemId, id: assets.id, naturalKey: assets.naturalKey })
    .from(newsItemAssets)
    .innerJoin(assets, eq(newsItemAssets.assetId, assets.id))
    .where(
      inArray(
        newsItemAssets.newsItemId,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(asc(assets.naturalKey));

  return rows.map((row) => ({
    ...row,
    assets: tags
      .filter((tag) => tag.newsItemId === row.id)
      .map(({ id, naturalKey }) => ({ id, naturalKey })),
  }));
}
