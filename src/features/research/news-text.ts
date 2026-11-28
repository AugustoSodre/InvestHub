// Text rules for stored news: what counts as the same story, and how much of
// it may be kept. Only a headline, a short snippet and the link are stored;
// never the full article.

/** Longest snippet stored or shown, in characters (issue #16). */
export const SNIPPET_MAX_LENGTH = 300;

/** Query parameters that track a click, not identify an article. */
const TRACKING_PARAMS = /^(utm_.+|fbclid|gclid|mc_cid|mc_eid)$/i;

/**
 * The URL a story is stored under: http(s) only, without tracking parameters
 * or fragment, so the same article reached from two feeds is stored once.
 * Null when the link is not an http(s) URL; such a link is never shown.
 */
export function canonicalUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  url.hash = "";
  for (const name of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.test(name)) url.searchParams.delete(name);
  }
  return url.toString();
}

/**
 * A headline folded to compare near-identical titles: case, accents,
 * punctuation and spacing are ignored. Two stories with the same key are one.
 */
export function titleKey(title: string): string {
  return foldText(title);
}

/** Lower-case, accent-free words separated by single spaces. */
export function foldText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .trim();
}

/**
 * A feed description reduced to plain text of at most SNIPPET_MAX_LENGTH
 * characters, cut on a word boundary with an ellipsis.
 */
export function toSnippet(html: string): string {
  const text = decodeEntities(
    html
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= SNIPPET_MAX_LENGTH) return text;

  const room = text.slice(0, SNIPPET_MAX_LENGTH - 1);
  const lastSpace = room.lastIndexOf(" ");
  return `${(lastSpace > 0 ? room.slice(0, lastSpace) : room).trimEnd()}…`;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
};

/** HTML character references left inside CDATA descriptions (WordPress writes `[&#8230;]`). */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, ref: string) => {
    if (ref.startsWith("#")) {
      const hex = ref[1] === "x" || ref[1] === "X";
      // eslint-disable-next-line hard-rules/no-number-parsing -- a character code point, not money
      const codePoint = Number.parseInt(ref.slice(hex ? 2 : 1), hex ? 16 : 10);
      return codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
    }
    return NAMED_ENTITIES[ref.toLowerCase()] ?? match;
  });
}
