/**
 * Conversion payout settlement, FX conversion, and outbound S2S request preparation.
 *
 * @module routes/postback/settlement
 */

import { queryOne } from "../../infra/db";
import { readClickContext } from "../../lib/click-context-store";
import { extractConversionDimensions } from "../../lib/conversion-context";
import { scopeConversionId, type ConversionOutboxRequest, type ConversionRecord } from "../../lib/conversions";
import { capiSecretEnv, readCapiConfig, readCapiCurrency } from "../../lib/capi/runtime-config";
import { buildCapiOutboxRequests, isUnifiedCapiOutboxEnabled } from "../../lib/postback-outbox-capi";
import { convertAmount, loadFxRates } from "../../lib/fx-rates";
import { resolveConversionPayout, type OfferPayoutPolicy } from "../../lib/offer-config";
import { sanitizeLoggedUrl } from "../../lib/outbound-url";
import {
  buildPostbackRequests,
  loadSourcePostback,
  type CampaignEntity,
  type SourceEntity,
} from "../../lib/postback-outbound";
import type { Ct3TokenPayload, Env } from "../../types";
import type {
  ExistingConversionMoneyRow,
  ParsedPostbackInput,
  PostbackEntityRef,
  PostbackResponders,
  PostbackRuntimeSettings,
} from "./types";

/** Prepared conversion record and outbound S2S/CAPI requests ready for atomic persistence. */
export interface SettledPostbackPayload {
  rec: ConversionRecord;
  requests: ConversionOutboxRequest[];
  destinationUrls: string[];
}

interface OfferPolicyRow {
  payout: number | null;
  currency: string | null;
  payout_type: string | null;
  payout_auto: number | null;
}

function parseOfferPayoutPolicy(offerResult: OfferPolicyRow | null): OfferPayoutPolicy | null {
  if (!offerResult || (offerResult.payout_type !== "CPA" && offerResult.payout_type !== "CPC")) return null;
  return {
    payout: typeof offerResult.payout === "number" ? offerResult.payout : null,
    currency: typeof offerResult.currency === "string" && offerResult.currency ? offerResult.currency : null,
    payoutType: offerResult.payout_type,
    payoutAuto: Number(offerResult.payout_auto) === 1,
  };
}

async function resolveAccountAmounts(
  env: Env,
  revenue: number,
  payout: number,
  currency: string | undefined,
  accountCurrency: string,
  revenueAccountPresent: boolean,
  payoutAccountPresent: boolean,
  existingConversion: ExistingConversionMoneyRow | null,
): Promise<{ revenueAccount: number | null; payoutAccount: number | null }> {
  let revenueAccount: number | null = existingConversion?.revenue_account ?? null;
  let payoutAccount: number | null = existingConversion?.payout_account ?? null;
  if (!revenueAccountPresent && !payoutAccountPresent) {
    return { revenueAccount, payoutAccount };
  }
  const sourceCurrency = (currency || "USD").toUpperCase();
  if (sourceCurrency === accountCurrency) {
    return { revenueAccount: revenue, payoutAccount: payout };
  }
  const { rates } = await loadFxRates(env);
  const revConv = convertAmount(revenue, sourceCurrency, accountCurrency, rates);
  const payConv = convertAmount(payout, sourceCurrency, accountCurrency, rates);
  revenueAccount = revConv.ok ? revConv.amount : null;
  payoutAccount = payConv.ok ? payConv.amount : null;
  return { revenueAccount, payoutAccount };
}

function pickFixedOfferPolicy(offerPolicy: OfferPayoutPolicy | null): OfferPayoutPolicy | null {
  return offerPolicy && offerPolicy.payoutType !== null && !offerPolicy.payoutAuto ? offerPolicy : null;
}

function pickMoneyAmount(present: boolean, current: number, existing: number | null | undefined): number {
  return present ? current : Number(existing ?? 0);
}

function resolveEffectiveMoney(
  input: ParsedPostbackInput,
  offerPolicy: OfferPayoutPolicy | null,
  existingConversion: ExistingConversionMoneyRow | null,
) {
  const fixedPolicy = pickFixedOfferPolicy(offerPolicy);
  const payoutPresent = input.payoutInput.present || fixedPolicy?.payout != null;
  const currencyPresent = input.explicitCurrency !== null || fixedPolicy?.currency != null;
  const settled = resolveConversionPayout(offerPolicy, { payout: input.payout, currency: input.currency });
  const existingCurrency = existingConversion?.currency || null;
  return {
    revenue: pickMoneyAmount(input.revenueInput.present, input.revenue, existingConversion?.revenue),
    payout: pickMoneyAmount(payoutPresent, settled.payout, existingConversion?.payout),
    cost: pickMoneyAmount(input.costInput.present, input.cost, existingConversion?.cost),
    currency: currencyPresent ? (settled.currency ?? input.currency) : (existingCurrency ?? input.defaultCurrency),
    payoutPresent,
    currencyPresent,
  };
}

async function applyMoneyAndFxSettlement(
  env: Env,
  rec: ConversionRecord,
  input: ParsedPostbackInput,
  offerPolicy: OfferPayoutPolicy | null,
  existingConversion: ExistingConversionMoneyRow | null,
  runtime: PostbackRuntimeSettings,
): Promise<void> {
  const money = resolveEffectiveMoney(input, offerPolicy, existingConversion);
  rec.revenue = money.revenue;
  rec.payout = money.payout;
  rec.cost = money.cost;
  rec.currency = money.currency;

  const accountCurrency = (runtime.main.currency || "USD").toUpperCase();
  rec.accountCurrency = accountCurrency;
  const existingAccountCurrency = existingConversion?.account_currency?.toUpperCase() ?? null;
  const accountCurrencyChanged = existingAccountCurrency !== accountCurrency;
  const revenueAccountPresent = input.revenueInput.present || money.currencyPresent || accountCurrencyChanged;
  const payoutAccountPresent = money.payoutPresent || money.currencyPresent || accountCurrencyChanged;
  const { revenueAccount, payoutAccount } = await resolveAccountAmounts(
    env,
    money.revenue,
    money.payout,
    money.currency,
    accountCurrency,
    revenueAccountPresent,
    payoutAccountPresent,
    existingConversion,
  );
  rec.revenueAccount = revenueAccount;
  rec.payoutAccount = payoutAccount;
  rec.present = {
    revenue: input.revenueInput.present,
    payout: money.payoutPresent,
    cost: input.costInput.present,
    currency: money.currencyPresent,
    revenueAccount: revenueAccountPresent,
    payoutAccount: payoutAccountPresent,
    isUnique: input.isUniquePresent,
  };
}

function buildInitialConversionRecord(
  input: ParsedPostbackInput,
  clickPayload: Ct3TokenPayload,
  networkScope: string,
  persistedConversionId: string,
): ConversionRecord {
  const { body, normalizedStatus, createdAt, revenue, payout, cost } = input;
  return {
    conversionId: persistedConversionId,
    rawTid: body.conversionId ?? "",
    clickId: clickPayload.clickId,
    campaignId: clickPayload.campaignId || body.campaignId,
    offerId: clickPayload.offerId || body.offerId,
    flowId: clickPayload.flowId || body.flowId,
    landingId: clickPayload.landingId || body.landingId,
    sourceId: clickPayload.sourceId || body.sourceId,
    revenue,
    payout,
    cost,
    currency: input.currency,
    networkScope,
    isUnique: input.isUnique,
    status: normalizedStatus.status,
    statusRaw: normalizedStatus.statusRaw,
    createdAt,
    clickDatetime: clickPayload.issuedAt,
  };
}

async function hydrateConversionFromClickContext(
  env: Env,
  rec: ConversionRecord,
  clickId: string,
  runtime: PostbackRuntimeSettings,
): Promise<void> {
  const canReadContext =
    Boolean(env.CLICK_CONTEXT_DO) &&
    Boolean(rec.campaignId) &&
    runtime.privacy.allowCollectingData === true &&
    runtime.privacySnapshotConfirmed === true;
  if (!canReadContext || !rec.campaignId) return;
  const result = await readClickContext(env, clickId, rec.campaignId).catch(() => null);
  if (result?.status === "captured") {
    Object.assign(rec, extractConversionDimensions(result.context));
  }
}

/** Loads campaign/source/offer/existing-conversion rows, settles payout and FX amounts, and builds outbound requests. */
export async function settlePostbackConversion(
  env: Env,
  input: ParsedPostbackInput,
  clickPayload: Ct3TokenPayload,
  authNetworkId: string | null,
  campaignEntity: PostbackEntityRef | undefined,
  runtime: PostbackRuntimeSettings,
  responders: PostbackResponders,
): Promise<{ ok: true; settled: SettledPostbackPayload } | { ok: false; response: Response }> {
  const networkScope = authNetworkId ? `network:${authNetworkId}` : "global";
  const conversionId = input.body.conversionId ?? "";
  const persistedConversionId = scopeConversionId(conversionId, networkScope);
  const rec = buildInitialConversionRecord(input, clickPayload, networkScope, persistedConversionId);

  let campaign: CampaignEntity | null;
  let source: SourceEntity | null;
  const needsExistingConversion =
    !input.revenueInput.present ||
    !input.payoutInput.present ||
    !input.costInput.present ||
    input.explicitCurrency === null;

  try {
    const [campaignResult, sourceResult, offerResult, existingConversion] = await Promise.all([
      rec.campaignId
        ? queryOne<CampaignEntity>(env.DB, "SELECT id, s2s_postbacks FROM campaigns WHERE id = ?", [rec.campaignId])
        : Promise.resolve(null),
      rec.sourceId ? loadSourcePostback(env.DB, rec.sourceId) : Promise.resolve(null),
      rec.offerId
        ? queryOne<OfferPolicyRow>(
            env.DB,
            "SELECT payout, currency, payout_type, payout_auto FROM offers WHERE id = ? AND archived_at IS NULL",
            [rec.offerId],
          )
        : Promise.resolve(null),
      needsExistingConversion
        ? queryOne<ExistingConversionMoneyRow>(
            env.DB,
            `SELECT revenue, payout, cost, currency, account_currency, revenue_account, payout_account
               FROM conversions WHERE conversion_id = ?`,
            [persistedConversionId],
          )
        : Promise.resolve(null),
      hydrateConversionFromClickContext(env, rec, clickPayload.clickId, runtime),
    ]);
    campaign = campaignResult;
    source = sourceResult;
    await applyMoneyAndFxSettlement(env, rec, input, parseOfferPayoutPolicy(offerResult), existingConversion, runtime);
  } catch {
    return {
      ok: false,
      response: await responders.failServer(
        503,
        "outbound configuration lookup unavailable",
        { click_id: clickPayload.clickId, conversion_id: conversionId },
        campaignEntity,
      ),
    };
  }

  const requests: ConversionOutboxRequest[] = [
    ...buildPostbackRequests(rec, campaign, source, null, runtime.conversionTypes),
  ];
  if (isUnifiedCapiOutboxEnabled(env)) {
    try {
      const [capiConfig, capiCurrency] = await Promise.all([readCapiConfig(env.DB), readCapiCurrency(env.DB)]);
      requests.push(...buildCapiOutboxRequests(rec, capiConfig, capiSecretEnv(env), capiCurrency));
    } catch {
      /* CAPI config lookup failure never blocks primary conversion settlement. */
    }
  }
  const destinationUrls = requests.map((request) => sanitizeLoggedUrl(request.url));
  return { ok: true, settled: { rec, requests, destinationUrls } };
}
