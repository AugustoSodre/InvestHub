import { describe, expect, it } from "vitest";
import { SNIPPET_MAX_LENGTH, canonicalUrl, titleKey, toSnippet } from "./news-text";

describe("canonicalUrl", () => {
  it("drops tracking parameters and the fragment", () => {
    expect(
      canonicalUrl(
        "https://www.infomoney.com.br/mercados/petrobras/?utm_source=rss&utm_medium=feed#comments",
      ),
    ).toBe("https://www.infomoney.com.br/mercados/petrobras/");
  });

  it("keeps parameters that identify the article and lower-cases the host", () => {
    expect(canonicalUrl("https://Finnhub.io/api/news?id=8c1d&fbclid=x&gclid=y")).toBe(
      "https://finnhub.io/api/news?id=8c1d",
    );
  });

  it("rejects anything that is not an http(s) URL", () => {
    expect(canonicalUrl("javascript:alert(1)")).toBeNull();
    expect(canonicalUrl("not a url")).toBeNull();
    expect(canonicalUrl("ftp://example.com/a")).toBeNull();
  });
});

describe("titleKey", () => {
  it("is the same for near-identical headlines", () => {
    expect(titleKey("Por que Petrobras caiu mais de 2% e pressionou o Ibovespa nesta sexta?")).toBe(
      titleKey("por que petrobras  caiu mais de 2% e pressionou o ibovespa nesta sexta"),
    );
    expect(titleKey("Petrobras (PETR4) sobe após balanço")).toBe(
      titleKey("Petrobras PETR4 sobe apos balanço!"),
    );
  });

  it("differs for different headlines", () => {
    expect(titleKey("Petrobras sobe")).not.toBe(titleKey("Petrobras cai"));
  });
});

describe("toSnippet", () => {
  it("strips HTML and decodes entities", () => {
    expect(
      toSnippet(
        '<p><img src="x.jpg" alt="" /></p><p>As ações da Petrobras (PETR4) recuaram &#8211; entenda &amp; veja [&#8230;]</p>',
      ),
    ).toBe("As ações da Petrobras (PETR4) recuaram – entenda & veja […]");
  });

  it("drops scripts and styles with their content", () => {
    expect(toSnippet("<style>p{}</style><script>alert(1)</script>Texto")).toBe("Texto");
  });

  it(`cuts long text to at most ${SNIPPET_MAX_LENGTH} characters, on a word boundary`, () => {
    const long = "palavra ".repeat(100);

    const snippet = toSnippet(long);

    expect(snippet.length).toBeLessThanOrEqual(SNIPPET_MAX_LENGTH);
    expect(snippet.endsWith("palavra…")).toBe(true);
  });

  it("leaves short text as is", () => {
    expect(toSnippet("  Curto  e\n direto ")).toBe("Curto e direto");
    expect(toSnippet("")).toBe("");
  });
});
