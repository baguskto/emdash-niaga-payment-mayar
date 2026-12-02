/**
 * Mayar fees: the estimate table per channel, and the actual fee read from Mayar's transaction list.
 *
 * Estimates (docs.mayar.id/mor/fees, checked 2 Dec 2026): an admin fee by plan on invoices (Starter 1.5 %, Business
 * 1 %, Enterprise 0 %) plus a channel fee (QRIS 0.7 %, virtual account Rp4.000, e-wallet 1.5 %, Jenius 2 %, card
 * 2.6 % + Rp2.000 before tax, minimarket Rp5.000 to Rp7.500). Percentages are added and applied to the whole amount,
 * rounded half up per order, so the Starter table equals FaRaQueen's estimate table (QRIS 2.2 %, VA 1.5 % + 4.000,
 * e-wallet 3 %, card 4.1 % + 2.000, other 1.5 % + 5.000). The invoice feature never passes fees to the buyer.
 *
 * Actual fees (checked live 30 Nov and 2 Dec 2026 on the shared account, read-only): the payment.received webhook,
 * GET /invoices/{id} and GET /transactions/{id} carry no fee. GET /transactions (the balance history) carries
 * `fee: [{ balanceHistoryType: "mayar_fee", debit }, { balanceHistoryType: "xendit_fee", debit }]` once a row is
 * settled. A freshly paid row has `status: "paid"` and `fee: []`, so only settled rows with fee entries count:
 * reading `[]` as a zero fee would store a wrong actual fee.
 */
import { percentOf } from "emdash-niaga-commerce-contracts";
import type { ActualFee, Money, PaymentMethodFamily } from "emdash-niaga-commerce-contracts";
import type { MayarPlan } from "./settings.js";
import { mayarMethodFamily } from "./methods.js";

/** Admin (platform) fee on invoices, percent, by Mayar plan. */
export const MAYAR_ADMIN_FEE_PCT: Readonly<Record<MayarPlan, number>> = { starter: 1.5, business: 1, enterprise: 0 };

export type MayarFeeChannel = "qris" | "virtual_account" | "ewallet" | "ewallet_jenius" | "card" | "retail_outlet" | "other";

export interface MayarChannelFee {
	/** Channel (payment processor) fee, percent of the amount. */
	pct: number;
	/** Flat channel fee in Rupiah. */
	flat: number;
}

/** Channel fees as Mayar publishes them. Minimarket and unknown channels use the lower bound of Rp5.000. */
export const MAYAR_CHANNEL_FEES: Readonly<Record<MayarFeeChannel, MayarChannelFee>> = {
	qris: { pct: 0.7, flat: 0 },
	virtual_account: { pct: 0, flat: 4000 },
	ewallet: { pct: 1.5, flat: 0 },
	ewallet_jenius: { pct: 2, flat: 0 },
	card: { pct: 2.6, flat: 2000 },
	retail_outlet: { pct: 0, flat: 5000 },
	other: { pct: 0, flat: 5000 },
};

export interface MayarFeeRow {
	channel: MayarFeeChannel;
	/** Admin plus channel percent. */
	pct: number;
	flat: number;
}

/** The estimate table for a plan, one row per channel, for the admin's fee settings page. */
export function mayarFeeTable(plan: MayarPlan = "starter"): MayarFeeRow[] {
	return (Object.keys(MAYAR_CHANNEL_FEES) as MayarFeeChannel[]).map((channel) => ({
		channel,
		pct: Math.round((MAYAR_ADMIN_FEE_PCT[plan] + MAYAR_CHANNEL_FEES[channel].pct) * 100) / 100,
		flat: MAYAR_CHANNEL_FEES[channel].flat,
	}));
}

/** Which fee row a family or a Mayar channel name ("QRIS", "VA_BCA", "ewallet/jenius") falls under. */
export function feeChannelFor(method: PaymentMethodFamily | string | null | undefined): MayarFeeChannel {
	const raw = String(method ?? "").toLowerCase();
	if (raw.includes("jenius")) return "ewallet_jenius";
	const family = (["qris", "virtual_account", "ewallet", "card", "retail_outlet"] as const).find((f) => f === raw) ?? mayarMethodFamily(raw);
	if (family === "bank_transfer") return "virtual_account";
	return family === "qris" || family === "virtual_account" || family === "ewallet" || family === "card" || family === "retail_outlet" ? family : "other";
}

/** Estimated fee for an amount: (admin % + channel %) of the whole amount, rounded half up, plus the flat part. */
export function estimateMayarFee(amount: number, method: PaymentMethodFamily | string | null | undefined, plan: MayarPlan = "starter"): { total: number; row: MayarFeeRow } {
	const channel = feeChannelFor(method);
	const row = mayarFeeTable(plan).find((r) => r.channel === channel)!;
	return { total: amount > 0 ? percentOf(amount, row.pct) + row.flat : 0, row };
}

const PART_KIND: Record<string, ActualFee["parts"][number]["kind"]> = { mayar_fee: "platform", xendit_fee: "channel" };

const partKind = (type: string): ActualFee["parts"][number]["kind"] => PART_KIND[type] ?? (/tax|vat|ppn/.test(type) ? "tax" : "other");

/**
 * Maps one page of GET /hl/v2/transactions to actual fees. Rows that are not settled or carry no fee entries are
 * skipped (their fee is not known yet). A row whose `transactionId` and `paymentLinkTransactionId` differ yields one
 * fee per id, so core can match on whichever id it stored.
 */
export function parseMayarTransactions(json: unknown, currency = "IDR"): ActualFee[] {
	const data = (json as { data?: unknown } | null)?.data;
	if (!Array.isArray(data)) return [];
	const out: ActualFee[] = [];
	for (const row of data as Record<string, unknown>[]) {
		if (!row || !Array.isArray(row.fee) || row.fee.length === 0) continue;
		const status = typeof row.status === "string" ? row.status.toLowerCase() : "";
		if (status && status !== "settled") continue;
		const sums = new Map<string, number>();
		for (const f of row.fee as Record<string, unknown>[]) {
			const debit = Number(f?.debit);
			if (!Number.isFinite(debit)) continue;
			const type = String(f?.balanceHistoryType ?? "fee");
			sums.set(type, (sums.get(type) ?? 0) + Math.round(debit));
		}
		if (!sums.size) continue;
		const money = (amount: number): Money => ({ amount, currency });
		const parts = [...sums].map(([label, amount]) => ({ kind: partKind(label), label, amount: money(amount) }));
		const total = parts.reduce((t, p) => t + p.amount.amount, 0);
		const gross = Math.round(Number(row.amount ?? row.credit ?? 0));
		const ids = new Set([row.transactionId, row.paymentLinkTransactionId].filter((v): v is string => typeof v === "string" && v.length > 0));
		for (const transactionId of ids) {
			const fee: ActualFee = { transactionId, grossAmount: money(gross), total: money(total), parts };
			if (typeof row.paymentLinkId === "string" && row.paymentLinkId) fee.invoiceId = row.paymentLinkId;
			if (typeof row.paymentMethod === "string" && row.paymentMethod) {
				fee.method = { family: mayarMethodFamily(row.paymentMethod), channel: row.paymentMethod };
			}
			const at = Number(row.createdAt);
			if (Number.isFinite(at) && at > 0) fee.settledAt = new Date(at).toISOString();
			out.push(fee);
		}
	}
	return out;
}
