"use server";

import { revalidatePath } from "next/cache";
import { currentUserId } from "@/shared/current-user";
import { todayIn } from "@/shared/dates";
import { appDb } from "@/shared/db/app-db";
import type { Currency } from "@/shared/db/enums";
import { TIME_ZONE } from "@/shared/i18n/config";
import { recordBuy, recordSell } from "./ledger";
import { TRADE_FIELDS, type TradeField, type TradeFieldErrors } from "./trade-input";

export type TradeFormState =
  | { status: "idle" }
  | {
      status: "saved";
      /** A sale's realized P&L as a plain decimal string (Decimal can't cross to the client). */
      realizedPnl?: { amount: string; currency: Currency };
    }
  | {
      status: "invalid";
      fieldErrors: TradeFieldErrors;
      /** What the user typed, so the form can show it again next to the errors. */
      values: Record<TradeField, string>;
    };

/** Form adapter for recordBuy: read the fields, call the domain, refresh the positions. */
export async function recordBuyAction(
  _previous: TradeFormState,
  formData: FormData,
): Promise<TradeFormState> {
  const values = tradeValues(formData);
  const result = await recordBuy(appDb(), currentUserId(), values, { today: today() });
  if (!result.ok) return { status: "invalid", fieldErrors: result.fieldErrors, values };

  revalidatePositions();
  return { status: "saved" };
}

/** Form adapter for recordSell: read the fields, call the domain, refresh the positions. */
export async function recordSellAction(
  _previous: TradeFormState,
  formData: FormData,
): Promise<TradeFormState> {
  const values = tradeValues(formData);
  const result = await recordSell(appDb(), currentUserId(), values, { today: today() });
  if (!result.ok) return { status: "invalid", fieldErrors: result.fieldErrors, values };

  revalidatePositions();
  return {
    status: "saved",
    realizedPnl: { amount: result.realizedPnl.toFixed(), currency: result.event.currency },
  };
}

function tradeValues(formData: FormData): Record<TradeField, string> {
  const field = (name: TradeField) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : "";
  };
  return Object.fromEntries(TRADE_FIELDS.map((name) => [name, field(name)])) as Record<
    TradeField,
    string
  >;
}

/** A future trade date is judged by the calendar in Brasília, not the server's clock zone. */
function today(): string {
  return todayIn(TIME_ZONE);
}

/** The positions page lives at src/app/posicoes. */
function revalidatePositions() {
  revalidatePath("/posicoes");
}
