"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { toDecimal } from "@/shared/decimal";
import { formatMoney } from "@/shared/i18n/format";
import { Button } from "@/shared/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { NativeSelect, NativeSelectOption } from "@/shared/ui/native-select";
import { recordBuyAction, recordSellAction, type TradeFormState } from "./actions";
import { MAX_DECIMAL_PLACES, type TradeField, type TradeFieldErrorCode } from "./trade-input";

const INITIAL_STATE: TradeFormState = { status: "idle" };

export type TradeKind = "buy" | "sell";
export type TradeAccountOption = { id: string; name: string };
export type TradeAssetOption = { id: string; naturalKey: string; name: string };

const ACTIONS = { buy: recordBuyAction, sell: recordSellAction } as const;

/** "invalid" reads differently for a choice, a date and a number. */
function errorKey(field: TradeField, code: TradeFieldErrorCode) {
  if (code !== "invalid") return code;
  if (field === "accountId" || field === "assetId") return "invalidChoice";
  if (field === "date") return "invalidDate";
  return "invalid";
}

/**
 * The "Registrar compra" or "Registrar venda" form: same fields, its own
 * labels (messages `ledger.buy.*` or `ledger.sell.*`) and server action.
 */
export function TradeForm({
  kind,
  accounts,
  assets,
  today,
  labelledBy,
}: {
  kind: TradeKind;
  accounts: TradeAccountOption[];
  assets: TradeAssetOption[];
  /** YYYY-MM-DD in Brasília: the default and the latest allowed trade date. */
  today: string;
  /** Id of the heading that names the form. */
  labelledBy?: string;
}) {
  const t = useTranslations("ledger");
  const [state, formAction, pending] = useActionState(ACTIONS[kind], INITIAL_STATE);

  const defaults: Record<TradeField, string> = {
    // A single account or asset is the only possible choice, so it comes pre-selected.
    accountId: accounts.length === 1 ? (accounts[0]?.id ?? "") : "",
    assetId: assets.length === 1 ? (assets[0]?.id ?? "") : "",
    date: today,
    quantity: "",
    unitPrice: "",
    fees: "",
  };
  const values = state.status === "invalid" ? state.values : defaults;
  const fieldErrors = state.status === "invalid" ? state.fieldErrors : {};

  const isInvalid = (field: TradeField) => fieldErrors[field] !== undefined;
  // Both forms share the page, so ids carry the kind.
  const idFor = (field: TradeField) => `${kind}-${field}`;

  // id, name and the ARIA links between a control and its error message.
  const controlProps = (field: TradeField) => {
    const invalid = isInvalid(field);
    return {
      id: idFor(field),
      name: field,
      "aria-invalid": invalid || undefined,
      "aria-describedby": invalid ? `${idFor(field)}-error` : undefined,
    };
  };

  const label = (field: TradeField) => (
    <FieldLabel htmlFor={idFor(field)}>{t(`${kind}.${field}`)}</FieldLabel>
  );

  const errorFor = (field: TradeField) => {
    const code = fieldErrors[field];
    if (!code) return null;
    return (
      <FieldError id={`${idFor(field)}-error`}>
        {t(`errors.${errorKey(field, code)}`, { max: MAX_DECIMAL_PLACES })}
      </FieldError>
    );
  };

  // Text with a decimal keypad, not type="number": PT-BR users type a comma.
  const decimalInput = (field: "quantity" | "unitPrice" | "fees") => (
    <Field data-invalid={isInvalid(field) || undefined}>
      {label(field)}
      <Input
        {...controlProps(field)}
        defaultValue={values[field]}
        placeholder={t(`${kind}.${field}Placeholder`)}
        inputMode="decimal"
        autoComplete="off"
      />
      {errorFor(field)}
    </Field>
  );

  const success = () => {
    if (state.status !== "saved" || pending) return null;
    if (!state.realizedPnl) return t(`${kind}.success`);
    const { amount, currency } = state.realizedPnl;
    return t("sell.successWithPnl", { pnl: formatMoney(toDecimal(amount), currency) });
  };

  return (
    <form action={formAction} noValidate aria-labelledby={labelledBy}>
      <FieldGroup>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={isInvalid("accountId") || undefined}>
            {label("accountId")}
            <NativeSelect
              {...controlProps("accountId")}
              defaultValue={values.accountId}
              className="w-full"
            >
              <NativeSelectOption value="">{t(`${kind}.accountPlaceholder`)}</NativeSelectOption>
              {accounts.map((account) => (
                <NativeSelectOption key={account.id} value={account.id}>
                  {account.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {errorFor("accountId")}
          </Field>

          <Field data-invalid={isInvalid("assetId") || undefined}>
            {label("assetId")}
            <NativeSelect
              {...controlProps("assetId")}
              defaultValue={values.assetId}
              className="w-full"
            >
              <NativeSelectOption value="">{t(`${kind}.assetPlaceholder`)}</NativeSelectOption>
              {assets.map((asset) => (
                <NativeSelectOption key={asset.id} value={asset.id}>
                  {`${asset.naturalKey} · ${asset.name}`}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {errorFor("assetId")}
          </Field>
        </div>

        <Field data-invalid={isInvalid("date") || undefined}>
          {label("date")}
          <Input {...controlProps("date")} type="date" max={today} defaultValue={values.date} />
          {errorFor("date")}
        </Field>

        <div className="grid gap-4 sm:grid-cols-3">
          {decimalInput("quantity")}
          {decimalInput("unitPrice")}
          {decimalInput("fees")}
        </div>

        <div className="flex items-center gap-3">
          <Button type="submit" disabled={pending}>
            {pending ? t(`${kind}.submitting`) : t(`${kind}.submit`)}
          </Button>
          <p role="status" className="text-sm text-muted-foreground">
            {success()}
          </p>
        </div>
      </FieldGroup>
    </form>
  );
}
