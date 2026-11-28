// Which words find news about an asset, per asset type (issue #16).
import type { AssetType } from "@/shared/db/enums";
import { foldText } from "./news-text";

/** The catalog fields news matching needs. */
export type NewsAsset = { id: string; type: AssetType; naturalKey: string; name: string };

export type NewsTerms = {
  /** Matched case-sensitively as a whole word. */
  ticker: string | null;
  /** Matched ignoring case and accents, as whole words. */
  name: string | null;
};

/** Listed assets: news names them by ticker and by company or fund name. */
const LISTED_TYPES: ReadonlySet<AssetType> = new Set([
  "BR_STOCK",
  "FII",
  "BDR",
  "BR_ETF",
  "US_STOCK",
  "US_ETF",
]);

/** Shorter tickers ("T", "ON") and names would match ordinary words. */
const MIN_TICKER_LENGTH = 3;
const MIN_NAME_LENGTH = 4;

/**
 * Search and match terms for an asset: ticker and name for equities, FIIs,
 * BDRs and ETFs; the coin or fund name for crypto and funds; the issuer for
 * bank and credit notes (CDB, LCI, LCA, LC, CRI, CRA), since their news risk is
 * the issuer's. The catalog has no issuer field yet, so its name stands in.
 * Tesouro Direto has no company behind it to follow.
 */
export function newsTerms(asset: NewsAsset): NewsTerms {
  if (asset.type === "TESOURO") return { ticker: null, name: null };
  const name = asset.name.trim() || null;
  if (!LISTED_TYPES.has(asset.type)) return { ticker: null, name };

  const ticker = asset.naturalKey.split("@")[0] ?? asset.naturalKey;
  // B3 assets added without a name are named after their ticker.
  return { ticker, name: name && name.toUpperCase() !== ticker ? name : null };
}

/** A Google News query for the asset (`"PETR4" OR "Petrobras"`), or null when it has no terms. */
export function newsSearchQuery(asset: NewsAsset): string | null {
  const { ticker, name } = newsTerms(asset);
  const quoted = [ticker, name]
    .filter((term): term is string => Boolean(term))
    .map((term) => `"${term.replaceAll('"', "").replace(/\s+/g, " ").trim()}"`);
  return quoted.length > 0 ? quoted.join(" OR ") : null;
}

/** Ids of the assets the text names, by ticker or by name, in the given order. */
export function mentionedAssets(text: string, assets: readonly NewsAsset[]): string[] {
  const folded = ` ${foldText(text)} `;
  return assets
    .filter((asset) => {
      const { ticker, name } = newsTerms(asset);
      const foldedName = name ? foldText(name) : "";
      return (
        (ticker !== null && ticker.length >= MIN_TICKER_LENGTH && hasWord(text, ticker)) ||
        (foldedName.length >= MIN_NAME_LENGTH && folded.includes(` ${foldedName} `))
      );
    })
    .map((asset) => asset.id);
}

function hasWord(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{Letter}\\p{Number}])${escaped}(?![\\p{Letter}\\p{Number}])`, "u").test(
    text,
  );
}
