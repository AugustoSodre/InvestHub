// Drizzle schema: every table lives here so drizzle-kit sees one file. Feature
// modules own the logic that reads and writes their tables.
import { sql } from "drizzle-orm";
import {
  date,
  index,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  ASSET_TYPES,
  COUNTRIES,
  CURRENCIES,
  LEDGER_EVENT_STATUSES,
  LEDGER_EVENT_TYPES,
  PRICE_SOURCES,
} from "./enums";

/**
 * v1 has a single user (the owner) and no auth. The row exists so every table
 * can carry a real `user_id` foreign key; migration 0002 seeds it.
 */
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const country = pgEnum("country", COUNTRIES);

export const currency = pgEnum("currency", CURRENCIES);

/** A brokerage or exchange where assets are held (glossary: Account). */
export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    institution: text("institution").notNull(),
    country: country("country").notNull(),
    currency: currency("currency").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Names are unique per user, ignoring case: "XP" and "xp" are the same account.
    uniqueIndex("accounts_user_id_name_key").on(t.userId, sql`lower(${t.name})`),
  ],
);

export const assetType = pgEnum("asset_type", ASSET_TYPES);

export const priceSource = pgEnum("price_source", PRICE_SOURCES);

/**
 * The typed asset catalog (glossary: Asset). Global, not per user: an asset is
 * canonical, and holdings belong to users through ledger events.
 */
export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: assetType("type").notNull(),
    /**
     * Identifies one instrument, e.g. `PETR4@B3` (ticker@exchange). Unique on
     * its own, not per type: HGLG11@B3 is one asset, whatever type it was given.
     */
    naturalKey: text("natural_key").notNull(),
    name: text("name").notNull(),
    currency: currency("currency").notNull(),
    /** Defaults from the type; the user can override it. */
    priceSource: priceSource("price_source").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("assets_natural_key_key").on(t.naturalKey)],
);

export const ledgerEventType = pgEnum("ledger_event_type", LEDGER_EVENT_TYPES);

export const ledgerEventStatus = pgEnum("ledger_event_status", LEDGER_EVENT_STATUSES);

/**
 * The transaction ledger (glossary: Ledger event), the source of truth.
 * Positions are derived from these rows, never stored. Amounts are in the
 * event's `currency` (the asset's own); wrap driver strings in Decimal at the
 * boundary.
 */
export const ledgerEvents = pgTable(
  "ledger_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id),
    type: ledgerEventType("type").notNull(),
    /** Trade date: a calendar day, no time zone. */
    date: date("date", { mode: "string" }).notNull(),
    quantity: numeric("quantity", { precision: 36, scale: 18 }).notNull(),
    unitPrice: numeric("unit_price").notNull(),
    fees: numeric("fees").notNull().default("0"),
    currency: currency("currency").notNull(),
    /** User-typed text: never goes into an LLM prompt (CLAUDE.md hard rules). */
    notes: text("notes"),
    status: ledgerEventStatus("status").notNull().default("CONFIRMED"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("ledger_events_user_id_account_id_asset_id_idx").on(t.userId, t.accountId, t.assetId),
  ],
);

/**
 * End-of-day prices (glossary: Snapshot), one row per asset per day. brapi's
 * free tier keeps only 3 months of history, so the app keeps its own from day
 * one; older days are backfilled from Yahoo. `close` is in `currency`.
 */
export const priceSnapshots = pgTable(
  "price_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id),
    /** The trading day the price belongs to, in São Paulo. */
    date: date("date", { mode: "string" }).notNull(),
    close: numeric("close").notNull(),
    currency: currency("currency").notNull(),
    /** The provider that answered (brapi, or yahoo as the fallback and for backfill). */
    source: priceSource("source").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("price_snapshots_asset_id_date_key").on(t.assetId, t.date)],
);

/**
 * Per-asset bookkeeping for the price refresh: how far back history was
 * backfilled, and the last time every provider failed for the asset.
 */
export const assetPriceStatus = pgTable("asset_price_status", {
  assetId: uuid("asset_id")
    .primaryKey()
    .references(() => assets.id),
  /** History was backfilled from this date on; null until the first backfill. */
  backfilledFrom: date("backfilled_from", { mode: "string" }),
  /** When the latest refresh found no provider able to price the asset. */
  lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
  /** Provider error codes from that failure, e.g. "brapi:rateLimited yahoo:unavailable". */
  lastFailure: text("last_failure"),
});

/** Last time a throttled action ran, by key (e.g. the manual price refresh). */
export const throttles = pgTable("throttles", {
  key: text("key").primaryKey(),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }).notNull(),
});
