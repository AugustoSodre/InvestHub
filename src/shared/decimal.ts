import DecimalJs from "decimal.js";

/**
 * Decimal for money, prices, quantities, rates and FX. Never use `number` for
 * these (see CLAUDE.md). 40 significant digits hold any numeric(36,18) value
 * exactly. Round explicitly (e.g. `toDecimalPlaces`) where a rule says so.
 */
export const Decimal = DecimalJs.clone({
  precision: 40,
  rounding: DecimalJs.ROUND_HALF_UP,
  toExpNeg: -40,
  toExpPos: 40,
});
export type Decimal = InstanceType<typeof Decimal>;

/** Optional sign, digits with an optional fraction, optional exponent. */
const PLAIN_DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/**
 * Wraps a string from the database driver, a form or a provider in a Decimal.
 * Takes strings only, so a float can't sneak in. Throws on anything that is
 * not a finite decimal number.
 */
export function toDecimal(raw: string): Decimal {
  const trimmed = raw.trim();
  // decimal.js also parses hex, binary, octal, NaN and Infinity; money values never use them.
  const value = PLAIN_DECIMAL.test(trimmed) ? new Decimal(trimmed) : undefined;
  // isFinite catches exponents beyond decimal.js's range, which overflow to Infinity.
  if (!value?.isFinite()) {
    throw new Error(`Invalid decimal: ${JSON.stringify(raw)}`);
  }
  return value;
}

/**
 * Wraps a number that a provider's JSON body was parsed into. A JSON number
 * becomes the closest double, and `String()` prints the shortest text that
 * round-trips to it, which is the provider's own decimal for anything up to 15
 * significant digits ("38.29" stays 38.29). Use only at the provider boundary.
 */
export function fromJsonNumber(value: number): Decimal {
  return toDecimal(String(value));
}

/** Formats a Decimal for a Postgres `numeric` column: plain digits, never exponent notation. */
export function toDbNumeric(value: Decimal): string {
  return value.toFixed();
}

/**
 * The only sanctioned Decimal-to-number conversion: Recharts props, display
 * only. Never feed the result back into a calculation (see CLAUDE.md). Lint
 * bans `Number()`, `parseFloat`, `parseInt` and `.toNumber()` everywhere else in src/.
 */
export function toChartNumber(value: Decimal): number {
  return value.toNumber();
}
