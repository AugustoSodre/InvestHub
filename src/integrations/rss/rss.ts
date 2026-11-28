// Generic RSS 2.0 reader, shared by the Brazilian news feeds and Google News
// search (ADR 0004). Reads only what a news feed item needs: the description
// is passed on raw (callers strip and shorten it) and `content:encoded`, the
// full article, is never read.
import { XMLParser } from "fast-xml-parser";

/** A feed that hangs would stall the whole ingestion run, so every call gets a deadline. */
const REQUEST_TIMEOUT_MS = 15_000;

export type RssItem = {
  title: string;
  link: string;
  /** The item's description as published, HTML included. Empty when missing. */
  description: string;
  /** Null when the feed gives no date or one that does not parse. */
  publishedAt: Date | null;
  /** The `<source>` element: Google News names the original outlet there. */
  sourceName: string | null;
};

export type RssFeedResult =
  | { ok: true; items: RssItem[] }
  /** `error` is a short English reason for the log, never shown in the UI. */
  | { ok: false; error: string };

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  // Keep every value a string: a numeric-looking title must not become a number.
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  // XML entities only; HTML inside a CDATA description stays as published.
  processEntities: true,
  htmlEntities: false,
  isArray: (_name, jpath) => jpath === "rss.channel.item",
});

/**
 * Parses an RSS 2.0 document into its items, in feed order. Items without a
 * title or link are skipped. Returns null when the text is not an RSS feed.
 */
export function parseRss(xml: string): RssItem[] | null {
  let document: unknown;
  try {
    document = parser.parse(xml);
  } catch {
    return null;
  }
  const channel = field(field(document, "rss"), "channel");
  if (channel === undefined) return null;

  const items = field(channel, "item");
  if (!Array.isArray(items)) return [];

  return items.flatMap((item): RssItem[] => {
    const title = text(field(item, "title"));
    const link = text(field(item, "link"));
    if (!title || !link) return [];
    return [
      {
        title,
        link,
        description: text(field(item, "description")),
        publishedAt: date(text(field(item, "pubDate"))),
        sourceName: text(field(item, "source")) || null,
      },
    ];
  });
}

/** Fetches and parses one feed. Never throws: failures come back with a reason. */
export async function fetchRssFeed(url: string | URL): Promise<RssFeedResult> {
  let body: string;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };
    body = await response.text();
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "request failed" };
  }
  const items = parseRss(body);
  return items ? { ok: true, items } : { ok: false, error: "not an RSS feed" };
}

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[name]
    : undefined;
}

/**
 * An element's text. An element with attributes (`<source url="...">`) parses
 * to an object holding its text under `#text`; mixed CDATA and text parse to
 * an array of parts.
 */
function text(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map(text).join(" ").trim();
  return typeof value === "object" && value !== null ? text(field(value, "#text")) : "";
}

function date(value: string): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
