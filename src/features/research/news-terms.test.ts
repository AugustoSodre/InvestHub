import { describe, expect, it } from "vitest";
import { mentionedAssets, newsSearchQuery, newsTerms, type NewsAsset } from "./news-terms";

const asset = (
  type: NewsAsset["type"],
  naturalKey: string,
  name: string,
  id = naturalKey,
): NewsAsset => ({ id, type, naturalKey, name });

const PETR4 = asset("BR_STOCK", "PETR4@B3", "Petrobras");
const VALE3 = asset("BR_STOCK", "VALE3@B3", "VALE3");
const VOO = asset("US_ETF", "VOO@NYSEARCA", "Vanguard S&P 500 ETF");

describe("newsTerms", () => {
  it.each(["BR_STOCK", "FII", "BDR", "BR_ETF", "US_STOCK", "US_ETF"] as const)(
    "uses the ticker and the name for %s",
    (type) => {
      expect(newsTerms(asset(type, "ABCD11@B3", "Fundo Exemplo"))).toEqual({
        ticker: "ABCD11",
        name: "Fundo Exemplo",
      });
    },
  );

  it("leaves the name out when it is only the ticker", () => {
    expect(newsTerms(VALE3)).toEqual({ ticker: "VALE3", name: null });
  });

  it.each(["CRYPTO", "INVESTMENT_FUND"] as const)("uses only the name for %s", (type) => {
    expect(newsTerms(asset(type, "key", "Bitcoin"))).toEqual({ ticker: null, name: "Bitcoin" });
  });

  it.each(["CDB", "LCI", "LCA", "LC", "CRI", "CRA"] as const)(
    "uses the issuer (the catalog name) for %s",
    (type) => {
      expect(newsTerms(asset(type, "key", "Banco Inter"))).toEqual({
        ticker: null,
        name: "Banco Inter",
      });
    },
  );

  it("has no terms for Tesouro Direto", () => {
    expect(newsTerms(asset("TESOURO", "LTN-2029", "Tesouro Prefixado 2029"))).toEqual({
      ticker: null,
      name: null,
    });
  });
});

describe("newsSearchQuery", () => {
  it("searches the ticker or the name", () => {
    expect(newsSearchQuery(PETR4)).toBe('"PETR4" OR "Petrobras"');
    expect(newsSearchQuery(VALE3)).toBe('"VALE3"');
    expect(newsSearchQuery(asset("CRYPTO", "bitcoin", "Bitcoin"))).toBe('"Bitcoin"');
    expect(newsSearchQuery(asset("TESOURO", "LTN-2029", "Tesouro"))).toBeNull();
  });

  it("drops double quotes from names so the query stays well formed", () => {
    expect(newsSearchQuery(asset("CDB", "k", 'Banco "XP"'))).toBe('"Banco XP"');
  });
});

describe("mentionedAssets", () => {
  it("finds every held ticker named in the text", () => {
    expect(
      mentionedAssets("Ibovespa fecha em queda com Petrobras (PETR4) e Vale (VALE3)", [
        PETR4,
        VALE3,
        VOO,
      ]),
    ).toEqual(["PETR4@B3", "VALE3@B3"]);
  });

  it("matches tickers as whole words only", () => {
    expect(mentionedAssets("PETR44 e XPETR4 não são PETR4?", [PETR4])).toEqual(["PETR4@B3"]);
    expect(mentionedAssets("PETR44 e XPETR4", [PETR4])).toEqual([]);
  });

  it("matches names ignoring case and accents", () => {
    const itau = asset("BR_STOCK", "ITUB4@B3", "Itaú Unibanco");
    expect(mentionedAssets("ITAU UNIBANCO anuncia JCP", [itau])).toEqual(["ITUB4@B3"]);
    expect(mentionedAssets("A petrobras informou", [PETR4])).toEqual(["PETR4@B3"]);
  });

  it("ignores very short tickers and names, which would match ordinary words", () => {
    const att = asset("US_STOCK", "T@NYSE", "AT");
    expect(mentionedAssets("T is AT the top", [att])).toEqual([]);
  });
});
