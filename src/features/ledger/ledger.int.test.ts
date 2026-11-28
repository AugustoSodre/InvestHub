import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { createAccount, type Account } from "@/features/accounts/accounts";
import { addAsset, type Asset } from "@/features/catalog/catalog";
import { SEEDED_USER_ID } from "@/shared/current-user";
import { toDecimal } from "@/shared/decimal";
import { accounts, assets, ledgerEvents, users } from "@/shared/db/schema";
import { testDb } from "../../../test/db";
import { listPositions, recordBuy, recordSell, type AssetPosition } from "./ledger";

const db = testDb();
const userId = SEEDED_USER_ID;
const OTHER_USER_ID = "00000000-0000-0000-0000-0000000000ff";

/** Fixed "today", so the future-date rule doesn't depend on the clock. */
const TODAY = "2026-06-30";
const options = { today: TODAY };

afterEach(async () => {
  await db.delete(ledgerEvents);
  await db.delete(accounts);
  await db.delete(assets);
  await db.delete(users).where(eq(users.id, OTHER_USER_ID));
});

async function account(name: string, owner = userId): Promise<Account> {
  const result = await createAccount(db, owner, {
    name,
    institution: `${name} Investimentos`,
    country: "BR",
    currency: "BRL",
  });
  if (!result.ok) throw new Error(`Could not create account ${name}.`);
  return result.account;
}

async function asset(ticker: string): Promise<Asset> {
  const result = await addAsset(db, { type: "BR_STOCK", ticker });
  if (!result.ok) throw new Error(`Could not add asset ${ticker}.`);
  return result.asset;
}

/** A valid buy form for the account and asset, with overrides. */
function buyInput(
  accountRow: Account,
  assetRow: Asset,
  fields: Partial<Record<string, string>> = {},
) {
  return {
    accountId: accountRow.id,
    assetId: assetRow.id,
    date: "2026-01-10",
    quantity: "100",
    unitPrice: "30.00",
    fees: "5.00",
    ...fields,
  };
}

/** A valid sell form: 50 @ 40.00 with 3.00 fees on Mar 2, with overrides. */
function sellInput(
  accountRow: Account,
  assetRow: Asset,
  fields: Partial<Record<string, string>> = {},
) {
  return buyInput(accountRow, assetRow, {
    date: "2026-03-02",
    quantity: "50",
    unitPrice: "40.00",
    fees: "3.00",
    ...fields,
  });
}

/** Decimals as plain strings, so a failure shows the exact digits. */
function plain(position: AssetPosition) {
  return {
    asset: position.asset.naturalKey,
    quantity: position.quantity.toFixed(),
    totalCost: position.totalCost.toFixed(),
    averagePrice: position.averagePrice?.toFixed() ?? null,
  };
}

function withPnl(position: AssetPosition) {
  return { ...plain(position), realizedPnl: position.realizedPnl.toFixed() };
}

async function storedEvents() {
  return db.select().from(ledgerEvents);
}

describe("recordBuy", () => {
  it("records a buy and derives the position: 100 @ 30.00 + 5.00 fees averages 30.05", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");

    const result = await recordBuy(db, userId, buyInput(xp, petr4), options);

    expect(result).toEqual({ ok: true, event: expect.objectContaining({ type: "BUY" }) });
    const rows = await storedEvents();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId,
      accountId: xp.id,
      assetId: petr4.id,
      type: "BUY",
      status: "CONFIRMED",
      date: "2026-01-10",
      currency: "BRL",
      notes: null,
    });
    expect(toDecimal(rows[0]!.quantity).toFixed()).toBe("100");
    expect(toDecimal(rows[0]!.unitPrice).toFixed()).toBe("30");
    expect(toDecimal(rows[0]!.fees).toFixed()).toBe("5");

    const { consolidated } = await listPositions(db, userId);
    expect(consolidated.map(plain)).toEqual([
      { asset: "PETR4@B3", quantity: "100", totalCost: "3005", averagePrice: "30.05" },
    ]);
  });

  it("weights a second buy into the average: + 50 @ 36.00 + 4.90 fees averages 32.066", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");
    await recordBuy(db, userId, buyInput(xp, petr4), options);

    const result = await recordBuy(
      db,
      userId,
      buyInput(xp, petr4, { date: "2026-02-03", quantity: "50", unitPrice: "36.00", fees: "4.90" }),
      options,
    );

    expect(result.ok).toBe(true);
    const { consolidated, byAccount } = await listPositions(db, userId);
    const expected = {
      asset: "PETR4@B3",
      quantity: "150",
      totalCost: "4809.9",
      averagePrice: "32.066",
    };
    expect(consolidated.map(plain)).toEqual([expected]);
    expect(byAccount.map((group) => group.positions.map(plain))).toEqual([[expected]]);
  });

  it("stores a crypto-like quantity exactly and reads it back without float rounding", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");

    const result = await recordBuy(
      db,
      userId,
      buyInput(xp, petr4, { quantity: "0.00012345", unitPrice: "350000", fees: "0" }),
      options,
    );

    expect(result.ok).toBe(true);
    const [row] = await storedEvents();
    // numeric(36,18) pads the fraction; the value is exact.
    expect(row?.quantity).toBe("0.000123450000000000");
    const { consolidated } = await listPositions(db, userId);
    expect(consolidated[0]?.quantity.toFixed()).toBe("0.00012345");
    expect(consolidated[0]?.totalCost.toFixed()).toBe("43.2075");
  });

  it("keeps all 18 decimal places of a quantity", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");

    await recordBuy(db, userId, buyInput(xp, petr4, { quantity: "0.123456789012345678" }), options);

    const { consolidated } = await listPositions(db, userId);
    expect(consolidated[0]?.quantity.toFixed()).toBe("0.123456789012345678");
  });

  it("accepts a comma as the decimal separator", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");

    const result = await recordBuy(
      db,
      userId,
      buyInput(xp, petr4, { unitPrice: "30,05", fees: "0,5" }),
      options,
    );

    expect(result.ok).toBe(true);
    const [row] = await storedEvents();
    expect(toDecimal(row!.unitPrice).toFixed()).toBe("30.05");
    expect(toDecimal(row!.fees).toFixed()).toBe("0.5");
  });

  it("treats blank fees as zero", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");

    const result = await recordBuy(db, userId, buyInput(xp, petr4, { fees: "  " }), options);

    expect(result.ok).toBe(true);
    const [row] = await storedEvents();
    expect(toDecimal(row!.fees).isZero()).toBe(true);
  });

  it("accepts today's date", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");

    const result = await recordBuy(db, userId, buyInput(xp, petr4, { date: TODAY }), options);

    expect(result.ok).toBe(true);
  });

  it("stores the asset's currency on the event", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");

    await recordBuy(db, userId, buyInput(xp, petr4), options);

    expect((await storedEvents())[0]?.currency).toBe(petr4.currency);
  });

  describe("validation: nothing is saved", () => {
    it("rejects a quantity of zero", async () => {
      const xp = await account("XP");
      const petr4 = await asset("PETR4");

      const result = await recordBuy(db, userId, buyInput(xp, petr4, { quantity: "0" }), options);

      expect(result).toEqual({ ok: false, fieldErrors: { quantity: "notPositive" } });
      expect(await storedEvents()).toHaveLength(0);
    });

    it("rejects a negative price", async () => {
      const xp = await account("XP");
      const petr4 = await asset("PETR4");

      const result = await recordBuy(
        db,
        userId,
        buyInput(xp, petr4, { unitPrice: "-30.00" }),
        options,
      );

      expect(result).toEqual({ ok: false, fieldErrors: { unitPrice: "notPositive" } });
      expect(await storedEvents()).toHaveLength(0);
    });

    it("rejects a future date", async () => {
      const xp = await account("XP");
      const petr4 = await asset("PETR4");

      const result = await recordBuy(
        db,
        userId,
        buyInput(xp, petr4, { date: "2026-07-01" }),
        options,
      );

      expect(result).toEqual({ ok: false, fieldErrors: { date: "future" } });
      expect(await storedEvents()).toHaveLength(0);
    });

    it("reports every invalid field at once", async () => {
      const xp = await account("XP");
      const petr4 = await asset("PETR4");

      const result = await recordBuy(
        db,
        userId,
        buyInput(xp, petr4, {
          date: "2027-01-01",
          quantity: "0",
          unitPrice: "-1",
          fees: "-0.01",
        }),
        options,
      );

      expect(result).toEqual({
        ok: false,
        fieldErrors: {
          date: "future",
          quantity: "notPositive",
          unitPrice: "notPositive",
          fees: "negative",
        },
      });
      expect(await storedEvents()).toHaveLength(0);
    });

    it("rejects a price of zero", async () => {
      const xp = await account("XP");
      const petr4 = await asset("PETR4");

      const result = await recordBuy(db, userId, buyInput(xp, petr4, { unitPrice: "0" }), options);

      expect(result).toEqual({ ok: false, fieldErrors: { unitPrice: "notPositive" } });
    });

    it("treats missing fields as required, not crashes", async () => {
      const result = await recordBuy(db, userId, {}, options);

      expect(result).toEqual({
        ok: false,
        fieldErrors: {
          accountId: "required",
          assetId: "required",
          date: "required",
          quantity: "required",
          unitPrice: "required",
        },
      });
    });

    it("treats blank fields as required", async () => {
      const result = await recordBuy(
        db,
        userId,
        { accountId: "", assetId: "", date: "", quantity: " ", unitPrice: "", fees: "" },
        options,
      );

      expect(result).toEqual({
        ok: false,
        fieldErrors: {
          accountId: "required",
          assetId: "required",
          date: "required",
          quantity: "required",
          unitPrice: "required",
        },
      });
    });

    it("rejects numbers that are not plain decimals", async () => {
      const xp = await account("XP");
      const petr4 = await asset("PETR4");

      const result = await recordBuy(
        db,
        userId,
        buyInput(xp, petr4, { quantity: "1e3", unitPrice: "1.000,50", fees: "abc" }),
        options,
      );

      expect(result).toEqual({
        ok: false,
        fieldErrors: { quantity: "invalid", unitPrice: "invalid", fees: "invalid" },
      });
    });

    it("rejects more decimal places or integer digits than numeric(36,18) holds", async () => {
      const xp = await account("XP");
      const petr4 = await asset("PETR4");

      const result = await recordBuy(
        db,
        userId,
        buyInput(xp, petr4, {
          quantity: "0.1234567890123456789",
          unitPrice: "1000000000000000000",
        }),
        options,
      );

      expect(result).toEqual({
        ok: false,
        fieldErrors: { quantity: "tooPrecise", unitPrice: "tooLarge" },
      });
    });

    it("rejects dates that do not exist or are not ISO dates", async () => {
      const xp = await account("XP");
      const petr4 = await asset("PETR4");

      const impossible = await recordBuy(
        db,
        userId,
        buyInput(xp, petr4, { date: "2026-02-30" }),
        options,
      );
      const malformed = await recordBuy(
        db,
        userId,
        buyInput(xp, petr4, { date: "10/01/2026" }),
        options,
      );

      expect(impossible).toEqual({ ok: false, fieldErrors: { date: "invalid" } });
      expect(malformed).toEqual({ ok: false, fieldErrors: { date: "invalid" } });
    });

    it("rejects an account or asset that does not exist", async () => {
      const xp = await account("XP");
      const petr4 = await asset("PETR4");
      const missing = "11111111-1111-4111-8111-111111111111";

      const result = await recordBuy(
        db,
        userId,
        buyInput(xp, petr4, { accountId: missing, assetId: missing }),
        options,
      );

      expect(result).toEqual({
        ok: false,
        fieldErrors: { accountId: "notFound", assetId: "notFound" },
      });
      expect(await storedEvents()).toHaveLength(0);
    });

    it("rejects ids that are not UUIDs", async () => {
      const result = await recordBuy(
        db,
        userId,
        { accountId: "xp", assetId: "PETR4", date: "2026-01-10", quantity: "1", unitPrice: "1" },
        options,
      );

      expect(result).toEqual({
        ok: false,
        fieldErrors: { accountId: "invalid", assetId: "invalid" },
      });
    });

    it("rejects another user's account", async () => {
      await db.insert(users).values({ id: OTHER_USER_ID });
      const theirs = await account("Theirs", OTHER_USER_ID);
      const petr4 = await asset("PETR4");

      const result = await recordBuy(db, userId, buyInput(theirs, petr4), options);

      expect(result).toEqual({ ok: false, fieldErrors: { accountId: "notFound" } });
      expect(await storedEvents()).toHaveLength(0);
    });
  });
});

describe("recordSell", () => {
  /** S03's state: 100 @ 30.00 + 5.00 (Jan 10) and 50 @ 36.00 + 4.90 (Feb 3), averaging 32.066. */
  async function s03(accountRow: Account, assetRow: Asset) {
    await buy(buyInput(accountRow, assetRow));
    await buy(
      buyInput(accountRow, assetRow, {
        date: "2026-02-03",
        quantity: "50",
        unitPrice: "36.00",
        fees: "4.90",
      }),
    );
  }

  async function buy(input: ReturnType<typeof buyInput>) {
    const result = await recordBuy(db, userId, input, options);
    if (!result.ok) throw new Error(`Buy rejected: ${JSON.stringify(result.fieldErrors)}`);
  }

  it("realizes 50 × 40.00 − 3.00 − 50 × 32.066 = R$ 393.70 and keeps the average price", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");
    await s03(xp, petr4);

    const result = await recordSell(db, userId, sellInput(xp, petr4), options);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.realizedPnl.toFixed()).toBe("393.7");
    expect(result.event).toMatchObject({
      userId,
      accountId: xp.id,
      assetId: petr4.id,
      type: "SELL",
      status: "CONFIRMED",
      date: "2026-03-02",
      currency: "BRL",
    });
    expect(toDecimal(result.event.quantity).toFixed()).toBe("50");
    expect(toDecimal(result.event.unitPrice).toFixed()).toBe("40");
    expect(toDecimal(result.event.fees).toFixed()).toBe("3");

    const { consolidated, closed } = await listPositions(db, userId);
    expect(consolidated.map(withPnl)).toEqual([
      {
        asset: "PETR4@B3",
        quantity: "100",
        totalCost: "3206.6",
        averagePrice: "32.066",
        realizedPnl: "393.7",
      },
    ]);
    expect(closed).toEqual([]);
  });

  it('rejects selling 101 when 100 are held ("quantidade maior que a posição")', async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");
    await buy(buyInput(xp, petr4));

    const result = await recordSell(db, userId, sellInput(xp, petr4, { quantity: "101" }), options);

    expect(result).toEqual({ ok: false, fieldErrors: { quantity: "exceedsPosition" } });
    expect(await storedEvents()).toHaveLength(1);
  });

  it("accepts selling exactly what is held", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");
    await buy(buyInput(xp, petr4));

    const result = await recordSell(db, userId, sellInput(xp, petr4, { quantity: "100" }), options);

    expect(result.ok).toBe(true);
  });

  it("rejects a sale dated before the first buy (no short selling)", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");
    await buy(buyInput(xp, petr4));

    const result = await recordSell(
      db,
      userId,
      sellInput(xp, petr4, { date: "2026-01-09", quantity: "1" }),
      options,
    );

    expect(result).toEqual({ ok: false, fieldErrors: { date: "noPosition" } });
    expect(await storedEvents()).toHaveLength(1);
  });

  it("accepts a sale on the same day as the buy", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");
    await buy(buyInput(xp, petr4));

    const result = await recordSell(
      db,
      userId,
      sellInput(xp, petr4, { date: "2026-01-10", quantity: "10" }),
      options,
    );

    expect(result.ok).toBe(true);
  });

  it("checks the quantity held at the sale's date, not today's", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");
    await s03(xp, petr4);

    // 150 held today, but only the first 100 were held on Jan 20.
    const result = await recordSell(
      db,
      userId,
      sellInput(xp, petr4, { date: "2026-01-20", quantity: "120" }),
      options,
    );

    expect(result).toEqual({ ok: false, fieldErrors: { quantity: "exceedsPosition" } });
  });

  it("rejects a back-dated sale that would leave a later sale without units", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");
    await buy(buyInput(xp, petr4));
    await recordSell(
      db,
      userId,
      sellInput(xp, petr4, { date: "2026-03-02", quantity: "80" }),
      options,
    );

    // 100 were held on Feb 1, but the Mar 2 sale of 80 would then oversell.
    const result = await recordSell(
      db,
      userId,
      sellInput(xp, petr4, { date: "2026-02-01", quantity: "30" }),
      options,
    );

    expect(result).toEqual({ ok: false, fieldErrors: { quantity: "breaksLaterSell" } });
    expect(await storedEvents()).toHaveLength(2);
  });

  it("closes the position on a full sell: quantity 0 under closed with its realized P&L", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");
    await s03(xp, petr4);

    await recordSell(db, userId, sellInput(xp, petr4, { quantity: "150" }), options);

    const { consolidated, byAccount, closed } = await listPositions(db, userId);
    expect(consolidated).toEqual([]);
    expect(byAccount).toEqual([]);
    expect(closed.map(withPnl)).toEqual([
      {
        asset: "PETR4@B3",
        quantity: "0",
        totalCost: "0",
        averagePrice: null,
        // 150 × 40.00 − 3.00 − 4809.90
        realizedPnl: "1187.1",
      },
    ]);
  });

  it("starts a fresh average price with a buy after a full sell", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");
    await s03(xp, petr4);
    await recordSell(db, userId, sellInput(xp, petr4, { quantity: "150" }), options);

    await buy(
      buyInput(xp, petr4, { date: "2026-04-01", quantity: "10", unitPrice: "20.00", fees: "1.00" }),
    );

    const { consolidated, closed } = await listPositions(db, userId);
    expect(consolidated.map(withPnl)).toEqual([
      {
        asset: "PETR4@B3",
        quantity: "10",
        totalCost: "201",
        averagePrice: "20.1",
        realizedPnl: "1187.1",
      },
    ]);
    expect(closed).toEqual([]);
  });

  it("sells from one account only: XP's quantity changes, Rico's does not", async () => {
    const xp = await account("XP");
    const rico = await account("Rico");
    const petr4 = await asset("PETR4");
    await buy(buyInput(xp, petr4));
    await buy(buyInput(rico, petr4, { quantity: "50", unitPrice: "36.00", fees: "4.90" }));

    const result = await recordSell(db, userId, sellInput(xp, petr4, { quantity: "40" }), options);

    expect(result.ok).toBe(true);
    const { consolidated, byAccount } = await listPositions(db, userId);
    expect(
      byAccount.map((group) => ({
        account: group.account.name,
        quantities: group.positions.map((p) => p.quantity.toFixed()),
      })),
    ).toEqual([
      { account: "Rico", quantities: ["50"] },
      { account: "XP", quantities: ["60"] },
    ]);
    expect(consolidated[0]?.quantity.toFixed()).toBe("110");
  });

  it("does not count another account's units: selling from an account with none is rejected", async () => {
    const xp = await account("XP");
    const rico = await account("Rico");
    const petr4 = await asset("PETR4");
    await buy(buyInput(rico, petr4));

    const result = await recordSell(db, userId, sellInput(xp, petr4, { quantity: "1" }), options);

    expect(result).toEqual({ ok: false, fieldErrors: { date: "noPosition" } });
  });

  it("keeps a closed account position's realized P&L in the asset's consolidated row", async () => {
    const xp = await account("XP");
    const rico = await account("Rico");
    const petr4 = await asset("PETR4");
    await buy(buyInput(xp, petr4, { quantity: "10", unitPrice: "50", fees: "0" }));
    await buy(buyInput(rico, petr4, { quantity: "10", unitPrice: "50", fees: "0" }));

    await recordSell(
      db,
      userId,
      sellInput(xp, petr4, { quantity: "10", unitPrice: "60", fees: "0" }),
      options,
    );

    const { consolidated, byAccount, closed } = await listPositions(db, userId);
    expect(consolidated.map(withPnl)).toEqual([
      {
        asset: "PETR4@B3",
        quantity: "10",
        totalCost: "500",
        averagePrice: "50",
        realizedPnl: "100",
      },
    ]);
    expect(byAccount.map((group) => group.account.name)).toEqual(["Rico"]);
    expect(closed).toEqual([]);
  });

  it("validates like a buy and saves nothing", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");
    await buy(buyInput(xp, petr4));

    const result = await recordSell(
      db,
      userId,
      sellInput(xp, petr4, { date: "2026-07-01", quantity: "0", unitPrice: "-1", fees: "x" }),
      options,
    );

    expect(result).toEqual({
      ok: false,
      fieldErrors: {
        date: "future",
        quantity: "notPositive",
        unitPrice: "notPositive",
        fees: "invalid",
      },
    });
    expect(await storedEvents()).toHaveLength(1);
  });

  it("rejects another user's account", async () => {
    await db.insert(users).values({ id: OTHER_USER_ID });
    const theirs = await account("Theirs", OTHER_USER_ID);
    const petr4 = await asset("PETR4");
    await recordBuy(db, OTHER_USER_ID, buyInput(theirs, petr4), options);

    const result = await recordSell(db, userId, sellInput(theirs, petr4), options);

    expect(result).toEqual({ ok: false, fieldErrors: { accountId: "notFound" } });
    expect(await storedEvents()).toHaveLength(1);
  });
});

describe("listPositions", () => {
  it("is empty when nothing was recorded", async () => {
    expect(await listPositions(db, userId)).toEqual({
      consolidated: [],
      byAccount: [],
      closed: [],
    });
  });

  it("sums the same asset across accounts in the consolidated view and keeps accounts apart", async () => {
    const xp = await account("XP");
    const rico = await account("Rico");
    const petr4 = await asset("PETR4");
    await recordBuy(db, userId, buyInput(xp, petr4), options);
    await recordBuy(
      db,
      userId,
      buyInput(rico, petr4, { quantity: "50", unitPrice: "36.00", fees: "4.90" }),
      options,
    );

    const { consolidated, byAccount } = await listPositions(db, userId);

    expect(consolidated.map(plain)).toEqual([
      { asset: "PETR4@B3", quantity: "150", totalCost: "4809.9", averagePrice: "32.066" },
    ]);
    // Accounts sorted by name: Rico before XP.
    expect(
      byAccount.map((group) => ({
        account: group.account.name,
        positions: group.positions.map(plain),
      })),
    ).toEqual([
      {
        account: "Rico",
        positions: [
          { asset: "PETR4@B3", quantity: "50", totalCost: "1804.9", averagePrice: "36.098" },
        ],
      },
      {
        account: "XP",
        positions: [
          { asset: "PETR4@B3", quantity: "100", totalCost: "3005", averagePrice: "30.05" },
        ],
      },
    ]);
  });

  it("lists each asset once per account, sorted by natural key", async () => {
    const xp = await account("XP");
    const vale3 = await asset("VALE3");
    const petr4 = await asset("PETR4");
    await recordBuy(db, userId, buyInput(xp, vale3, { quantity: "10", fees: "0" }), options);
    await recordBuy(db, userId, buyInput(xp, petr4), options);

    const { consolidated, byAccount } = await listPositions(db, userId);

    expect(consolidated.map((p) => p.asset.naturalKey)).toEqual(["PETR4@B3", "VALE3@B3"]);
    expect(byAccount[0]?.positions.map((p) => p.asset.naturalKey)).toEqual([
      "PETR4@B3",
      "VALE3@B3",
    ]);
    expect(consolidated[0]?.asset).toMatchObject({ name: "PETR4", currency: "BRL" });
  });

  it("leaves out pending events", async () => {
    const xp = await account("XP");
    const petr4 = await asset("PETR4");
    await recordBuy(db, userId, buyInput(xp, petr4), options);
    await db.insert(ledgerEvents).values({
      userId,
      accountId: xp.id,
      assetId: petr4.id,
      type: "BUY",
      status: "PENDING",
      date: "2026-03-01",
      quantity: "10",
      unitPrice: "1",
      fees: "0",
      currency: "BRL",
    });

    const { consolidated } = await listPositions(db, userId);

    expect(consolidated.map(plain)).toEqual([
      { asset: "PETR4@B3", quantity: "100", totalCost: "3005", averagePrice: "30.05" },
    ]);
  });

  it("lists only the given user's positions", async () => {
    await db.insert(users).values({ id: OTHER_USER_ID });
    const theirs = await account("Theirs", OTHER_USER_ID);
    const petr4 = await asset("PETR4");
    await recordBuy(db, OTHER_USER_ID, buyInput(theirs, petr4), options);

    expect(await listPositions(db, userId)).toEqual({
      consolidated: [],
      byAccount: [],
      closed: [],
    });
    expect((await listPositions(db, OTHER_USER_ID)).consolidated).toHaveLength(1);
  });
});
