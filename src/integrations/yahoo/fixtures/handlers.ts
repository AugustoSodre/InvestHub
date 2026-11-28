// MSW handlers that replay Yahoo chart fixtures. Test-only: nothing in the app imports this.
//
// chart-petr4-sa.json and chart-not-found.json are synthesized from the shape
// of Yahoo's v8 chart endpoint (GET /v8/finance/chart/PETR4.SA?period1=..&
// period2=..&interval=1d), not recorded: the agent that wrote S05 had no
// network access. They carry every field yahoo-finance2 validates, so the
// library parses them as it would a live answer. Closes keep Yahoo's float32
// noise (37.290000915527344) because the adapter must round it away. Daily
// bars are stamped 13:00 UTC (the B3 open), as Yahoo does. 2026-11-20 is
// missing on purpose: it was a B3 holiday (Consciência Negra).
//
// yahooDailyHistory() synthesizes a bar for every weekday in the requested
// range, standing in for a long backfill answer.
import { http, HttpResponse } from "msw";
import { YAHOO_CHART_URL } from "../yahoo";
import notFound from "./chart-not-found.json";
import petr4 from "./chart-petr4-sa.json";

const ONE_DAY_SECONDS = 86_400;

/** Matches any symbol's chart request. */
export const YAHOO_CHART_PATTERN = `${YAHOO_CHART_URL}/:symbol`;

/** PETR4.SA's last four sessions up to R$ 38.00 on 2026-11-24; any other symbol is not found. */
export const yahooChartFromFixtures = http.get(YAHOO_CHART_PATTERN, ({ params }) =>
  params.symbol === "PETR4.SA"
    ? HttpResponse.json(petr4)
    : HttpResponse.json(notFound, { status: 404 }),
);

export const yahooChartRateLimited = http.get(
  YAHOO_CHART_PATTERN,
  () => new HttpResponse("Too Many Requests", { status: 429 }),
);

export const yahooChartServerError = http.get(
  YAHOO_CHART_PATTERN,
  () => new HttpResponse("Internal Server Error", { status: 500 }),
);

export type Bar = { timestamp: number; close: number | null };

/** The PETR4.SA fixture with its symbol, bars and latest price replaced. */
export function yahooChartBody(
  symbol: string,
  bars: Bar[],
  latest: { price: number; time: number } = {
    price: bars.at(-1)?.close ?? 1,
    time: bars.at(-1)?.timestamp ?? 0,
  },
) {
  const [result] = petr4.chart.result;
  const closes = bars.map((bar) => bar.close);
  return {
    chart: {
      result: [
        {
          ...result!,
          meta: {
            ...result!.meta,
            symbol,
            regularMarketPrice: latest.price,
            regularMarketTime: latest.time,
          },
          timestamp: bars.map((bar) => bar.timestamp),
          indicators: {
            quote: [{ open: closes, high: closes, low: closes, close: closes, volume: closes }],
            adjclose: [{ adjclose: closes }],
          },
        },
      ],
      error: null,
    },
  };
}

/** One bar per weekday from `from` to `to` (YYYY-MM-DD, both included), stamped 13:00 UTC. */
export function weekdayBars(from: string, to: string, closeFor: (date: string) => number): Bar[] {
  const bars: Bar[] = [];
  const last = Date.parse(`${to}T13:00:00Z`) / 1000;
  for (let timestamp = Date.parse(`${from}T13:00:00Z`) / 1000; timestamp <= last; ) {
    const day = new Date(timestamp * 1000);
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) {
      bars.push({ timestamp, close: closeFor(day.toISOString().slice(0, 10)) });
    }
    timestamp += ONE_DAY_SECONDS;
  }
  return bars;
}

/**
 * Any symbol's chart, answered with a weekday bar for every day from `from` to
 * `to`, priced by `closeFor`. `requests` collects the URLs asked for.
 */
export function yahooDailyHistory(
  from: string,
  to: string,
  closeFor: (date: string) => number,
  requests: URL[] = [],
) {
  return http.get(YAHOO_CHART_PATTERN, ({ request, params }) => {
    requests.push(new URL(request.url));
    return HttpResponse.json(
      yahooChartBody(String(params.symbol), weekdayBars(from, to, closeFor)),
    );
  });
}
