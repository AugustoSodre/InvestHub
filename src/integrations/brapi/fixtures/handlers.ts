// MSW handlers that replay brapi fixtures. Test-only: nothing in the app imports this.
//
// Recorded live on 2026-11-24 with one-off curl calls, no token, trimmed to the
// fields the adapter reads:
// - list-petr4.json, list-hglg11.json: GET /api/quote/list?search=<q>&limit=10.
//   The list endpoint answered without a token.
// - missing-token.json: GET /api/quote/HGLG11 without a token (HTTP 401). The
//   list endpoint does not require a token today, so the body comes from the
//   quote endpoint; brapi uses the same error shape on every endpoint.
// - invalid-token.json: GET /api/quote/HGLG11 with a made-up Bearer token (HTTP 401).
//
// brapi's `name` varies between calls: HGLG11 came back both as "PÁTRIA LOG -
// FUNDO DE INVESTIMENTO IMOBILIÁRIO - RESPONSABILIDADE LIMITADA" and as "FII
// HGLG PAX". The fixtures keep the names from the 2026-11-24 recording, so
// tests assert on those, not on whatever brapi returns today.
//
// The partial searches PETR and HGLG are synthesized, not recorded: they replay
// list-petr4.json and list-hglg11.json, standing in for brapi's longer real
// answers so tests can tell sandbox matches (PETR4) from token-only ones (HGLG11).
//
// RATE_LIMITED_BODY below is synthesized, not recorded: brapi documents HTTP 429
// with a Retry-After header but gives no example body, and we do not hammer the
// API to provoke one. The adapter only reads the status code.
//
// quote-petr4.json and quote-not-found.json (GET /api/quote/<ticker>) are
// synthesized from brapi's documented response shape, not recorded: the agent
// that wrote S05 had no network access. The price (38.00) is the S05
// acceptance-criteria value. Re-record with one curl call when convenient; the
// adapter reads only `symbol`, `currency`, `regularMarketPrice` and
// `regularMarketTime`.
import { http, HttpResponse } from "msw";
import { BRAPI_BASE_URL } from "../brapi";
import hglg11 from "./list-hglg11.json";
import invalidToken from "./invalid-token.json";
import missingToken from "./missing-token.json";
import petr4 from "./list-petr4.json";
import quoteNotFound from "./quote-not-found.json";
import quotePetr4 from "./quote-petr4.json";

export const BRAPI_LIST_URL = `${BRAPI_BASE_URL}/api/quote/list`;

/** One ticker's quote. Also matches /api/quote/list, so register one or the other. */
export const BRAPI_QUOTE_URL = `${BRAPI_BASE_URL}/api/quote/:ticker`;

/** The recorded PETR4 quote with its symbol, price and time replaced. */
export function brapiQuoteBody(
  ticker: string,
  price: number,
  time = quotePetr4.results[0]!.regularMarketTime,
) {
  return {
    ...quotePetr4,
    results: [
      {
        ...quotePetr4.results[0]!,
        symbol: ticker,
        regularMarketPrice: price,
        regularMarketTime: time,
      },
    ],
  };
}

/** PETR4 at R$ 38.00 on 2026-11-24; any other ticker is not found. */
export const brapiQuoteFromFixtures = http.get(BRAPI_QUOTE_URL, ({ params }) =>
  params.ticker === "PETR4"
    ? HttpResponse.json(quotePetr4)
    : HttpResponse.json(quoteNotFound, { status: 404 }),
);

export const brapiQuoteRateLimited = http.get(BRAPI_QUOTE_URL, () =>
  HttpResponse.json(RATE_LIMITED_BODY, { status: 429, headers: { "Retry-After": "60" } }),
);

export const brapiQuoteServerError = http.get(
  BRAPI_QUOTE_URL,
  () => new HttpResponse("Bad Gateway", { status: 502 }),
);

/** Synthesized (see the note above). */
export const RATE_LIMITED_BODY = {
  error: true,
  message: "Too many requests",
  code: "RATE_LIMITED",
};

const LIST_FIXTURES: Record<string, unknown> = {
  PETR4: petr4,
  HGLG11: hglg11,
  // Synthesized (see the note above).
  PETR: petr4,
  HGLG: hglg11,
};

/** Search answered from the recorded fixtures; an unknown query finds nothing. */
export const brapiListFromFixtures = http.get(BRAPI_LIST_URL, ({ request }) => {
  const search = new URL(request.url).searchParams.get("search") ?? "";
  return HttpResponse.json(LIST_FIXTURES[search] ?? { stocks: [] });
});

export const brapiListRateLimited = http.get(BRAPI_LIST_URL, () =>
  HttpResponse.json(RATE_LIMITED_BODY, { status: 429, headers: { "Retry-After": "60" } }),
);

export const brapiListServerError = http.get(
  BRAPI_LIST_URL,
  () => new HttpResponse("Internal Server Error", { status: 500 }),
);

export const brapiListMissingToken = http.get(BRAPI_LIST_URL, () =>
  HttpResponse.json(missingToken, { status: 401 }),
);

export const brapiListInvalidToken = http.get(BRAPI_LIST_URL, () =>
  HttpResponse.json(invalidToken, { status: 401 }),
);
