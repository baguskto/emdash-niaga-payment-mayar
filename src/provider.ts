/**
 * Mayar as a PaymentProvider (Mayar Headless API v2). Ported from FaRaQueen (`providers/mayar.ts`, `webhooks.ts`,
 * `mayar-fees.ts`), which runs it in production on a Mayar account shared with three other apps.
 *
 * What Mayar supports, as of 2 Dec 2026:
 * - hosted invoices with negative lines (discounts), a redirect URL and `extraData`;
 * - status re-check: GET /invoices/{id}, plus GET /transactions/{id} for the payment method of a paid invoice;
 * - closing an invoice: POST /invoices/{id}/close (the official CLI), with POST /products/{id}/close as fallback
 *   (the v2 migration guide: "invoices are payment links"). Not yet verified live, see the README;
 * - actual fees only in the transaction list, after settlement;
 * - NO refund API: refunds are made in the Mayar dashboard or by bank transfer and recorded by core
 *   (`capabilities.refunds = "manual"`, so this provider has no `refund()` method);
 * - NO expiry: Mayar keeps an invoice payable after `expiredAt`, so core must accept late payments;
 * - no idempotency key: core calls `createInvoice` once per attempt and stores the invoice id;
 * - IDR only.
 */
import { ProviderError, isProviderError } from "emdash-niaga-commerce-contracts";
import type {
	ActualFee,
	ConnectionCheck,
	CreateInvoiceInput,
	CreatedInvoice,
	MessageKey,
	Money,
	PaymentCapabilities,
	PaymentMethodFamily,
	PaymentProvider,
	PaymentSnapshot,
	PaymentStatus,
	PaymentWebhookEvent,
	ProviderRuntime,
	RawWebhook,
	WebhookVerdict,
} from "emdash-niaga-commerce-contracts";
import { PROVIDER, dataObject, isoFrom, mayarRequest, type MayarEnvelope } from "./client.js";
import { estimateMayarFee, parseMayarTransactions } from "./fees.js";
import { mayarMethodFamily } from "./methods.js";
import { readSettings, type MayarSettings, type MayarSettingsInput } from "./settings.js";
import { MAYAR_WEBHOOK_HEADERS, parseMayarWebhook, verifyMayarWebhook } from "./webhook.js";

export const MAYAR_PROVIDER_ID = PROVIDER;

/**
 * The contract version this adapter was written and tested against. A literal on purpose: reading CONTRACT_VERSION
 * from the installed contracts package would always match and defeat core's compatibility check.
 */
export const MAYAR_CONTRACT_RANGE = "^0.1.0";

export const MAYAR_CAPABILITIES: PaymentCapabilities = {
	refunds: "manual",
	partialRefunds: false,
	cancelInvoice: true,
	honoursExpiry: false,
	actualFees: true,
	negativeLines: true,
	recurring: false,
	splits: false,
	checkoutStyles: ["hosted"],
};

export interface MayarProviderOptions {
	/** Defaults for non-secret settings, normally the options given to `niagaPaymentMayar()` in astro.config. */
	defaults?: MayarSettingsInput;
}

type Json = Record<string, unknown>;

/** Invoice status words Mayar uses, mapped to the contract. Unknown words read as open: never paid by accident. */
function mapStatus(raw: unknown, expiredAt: string | undefined, now: Date): PaymentStatus {
	const s = String(raw ?? "").toLowerCase();
	if (s === "paid" || s === "settled" || s === "success") return "paid";
	if (s === "expired") return "expired";
	if (s === "failed") return "failed";
	if (s === "refunded") return "refunded";
	if (s === "closed" || s === "close" || s === "cancelled") {
		return expiredAt && Date.parse(expiredAt) <= now.getTime() ? "expired" : "cancelled";
	}
	return "open";
}

/** Mayar wants a local mobile number without "+": "+6281234567890" becomes "6281234567890". */
const mobileFor = (phone: string) => phone.replace(/[^\d]/g, "");

function emailFor(input: CreateInvoiceInput, s: MayarSettings): string {
	if (input.customer.email?.trim()) return input.customer.email.trim();
	let domain = s.fallbackEmailDomain;
	if (!domain) {
		try {
			domain = `buyer.${new URL(input.returnUrl).hostname}`;
		} catch {
			domain = "buyer.invalid";
		}
	}
	return `${mobileFor(input.customer.phone) || "buyer"}@${domain}`;
}

/** Invoice detail without the buyer and merchant objects, for the support copy core stores. */
function supportCopy(d: Json): Json {
	const { customer: _customer, user: _user, ...rest } = d;
	return rest;
}

export class MayarPaymentProvider implements PaymentProvider {
	readonly kind = "payment" as const;
	readonly id = MAYAR_PROVIDER_ID;
	readonly label = "Mayar";
	readonly contract = MAYAR_CONTRACT_RANGE;
	readonly countries = ["ID"];
	readonly currencies = ["IDR"];
	readonly capabilities = MAYAR_CAPABILITIES;
	readonly webhookHeaders = MAYAR_WEBHOOK_HEADERS;
	readonly credentialFields = [
		{ name: "apiKey", secret: true, label: { key: "mayar.credentials.apiKey" }, help: { key: "mayar.credentials.apiKey.help" }, env: "MAYAR_API_KEY" },
		{ name: "webhookToken", secret: true, label: { key: "mayar.credentials.webhookToken" }, help: { key: "mayar.credentials.webhookToken.help" }, env: "MAYAR_WEBHOOK_TOKEN" },
	];

	private readonly defaults: MayarSettingsInput;

	constructor(opts: MayarProviderOptions = {}) {
		this.defaults = { ...opts.defaults };
	}

	/** Effective settings for this runtime. */
	settings(rt: Pick<ProviderRuntime, "settings">): MayarSettings {
		return readSettings(rt, this.defaults);
	}

	async checkConnection(rt: ProviderRuntime): Promise<ConnectionCheck> {
		const s = this.settings(rt);
		const mode = s.mode === "production" ? "live" : "sandbox";
		try {
			await mayarRequest(rt, s, "/payment-channels");
			return { ok: true, mode, message: { key: "mayar.connection.ok" } };
		} catch (err) {
			const code = isProviderError(err) ? err.code : "unknown";
			return { ok: false, mode, message: { key: `mayar.connection.${code}` } };
		}
	}

	/** The invoice body Mayar receives, exposed for tests and for support. */
	invoiceBody(rt: ProviderRuntime, input: CreateInvoiceInput): Json {
		const s = this.settings(rt);
		if (input.amount.currency !== "IDR") throw new ProviderError(PROVIDER, "invalid_request", `Mayar only charges IDR, got ${input.amount.currency}`);
		if (!Number.isInteger(input.amount.amount) || input.amount.amount <= 0) {
			throw new ProviderError(PROVIDER, "invalid_request", "amount must be a positive whole number of Rupiah");
		}
		const sum = input.lines.reduce((total, l) => total + l.quantity * l.unitPrice.amount, 0);
		if (sum !== input.amount.amount) throw new ProviderError(PROVIDER, "invalid_request", `lines add up to ${sum}, amount is ${input.amount.amount}`);
		for (const l of input.lines) {
			if (l.unitPrice.currency !== "IDR") throw new ProviderError(PROVIDER, "invalid_request", `line "${l.description}" is not in IDR`);
		}
		const description = s.descriptionMarker ? `${s.descriptionMarker}${input.orderCode} ${input.description}` : input.description;
		return {
			name: input.customer.name,
			email: emailFor(input, s),
			mobile: mobileFor(input.customer.phone),
			redirectUrl: input.returnUrl,
			description,
			expiredAt: input.expiresAt,
			items: input.lines.map((l) => ({ description: l.description, quantity: l.quantity, rate: l.unitPrice.amount })),
			extraData: { ...input.metadata, orderCode: input.orderCode, noCustomer: input.orderCode, idempotencyKey: input.idempotencyKey },
		};
	}

	async createInvoice(rt: ProviderRuntime, input: CreateInvoiceInput): Promise<CreatedInvoice> {
		const s = this.settings(rt);
		const body = this.invoiceBody(rt, input);
		const d = dataObject(await mayarRequest(rt, s, "/invoices/create", { method: "POST", body }), "create invoice");
		const invoiceId = typeof d.id === "string" ? d.id : undefined;
		const paymentUrl = typeof d.link === "string" ? d.link : undefined;
		if (!invoiceId || !paymentUrl) throw new ProviderError(PROVIDER, "unknown", "invoice response without id or link", { retryable: false });
		const out: CreatedInvoice = { invoiceId, paymentUrl, raw: d };
		if (typeof d.transactionId === "string" && d.transactionId) out.transactionId = d.transactionId;
		const expiresAt = isoFrom(d.expiredAt);
		if (expiresAt) out.expiresAt = expiresAt;
		return out;
	}

	async getPayment(rt: ProviderRuntime, invoiceId: string): Promise<PaymentSnapshot> {
		const s = this.settings(rt);
		const d = dataObject(await mayarRequest(rt, s, `/invoices/${encodeURIComponent(invoiceId)}`), "invoice detail");
		const expiredAt = isoFrom(d.expiredAt);
		const status = mapStatus(d.status, expiredAt, rt.now());
		const amount = Number(d.amount);
		if (!Number.isFinite(amount)) throw new ProviderError(PROVIDER, "unknown", `invoice ${invoiceId} has no amount`, { retryable: true });
		const snap: PaymentSnapshot = { invoiceId: typeof d.id === "string" ? d.id : invoiceId, status, amount: { amount: Math.round(amount), currency: "IDR" } };
		if (typeof d.transactionId === "string" && d.transactionId) snap.transactionId = d.transactionId;
		const raw: Json = { invoice: supportCopy(d) };
		if (status === "paid") {
			const tx = await this.paidTransaction(rt, s, d);
			if (tx) {
				if (typeof tx.paymentMethod === "string" && tx.paymentMethod) snap.method = { family: mayarMethodFamily(tx.paymentMethod), channel: tx.paymentMethod };
				const paidAt = isoFrom(tx.updatedAt) ?? isoFrom(tx.createdAt);
				if (paidAt) snap.paidAt = paidAt;
				if (typeof tx.id === "string") snap.transactionId = tx.id;
				raw.transaction = supportCopy(tx);
			}
		}
		snap.raw = raw;
		return snap;
	}

	/**
	 * v2 invoice detail lists transaction ids only, so the method and time of payment come from the transaction
	 * itself. Best effort: a failure here leaves the snapshot paid, just without the method.
	 */
	private async paidTransaction(rt: ProviderRuntime, s: MayarSettings, invoice: Json): Promise<Json | undefined> {
		const ids = new Set<string>();
		if (typeof invoice.transactionId === "string" && invoice.transactionId) ids.add(invoice.transactionId);
		if (Array.isArray(invoice.transactions)) {
			for (const t of invoice.transactions as Json[]) if (typeof t?.id === "string" && t.id) ids.add(t.id);
		}
		for (const id of [...ids].slice(0, 3)) {
			try {
				const tx = dataObject(await mayarRequest(rt, s, `/transactions/${encodeURIComponent(id)}`), "transaction detail");
				if (["paid", "settled", "success"].includes(String(tx.status ?? "").toLowerCase())) return tx;
			} catch (err) {
				rt.log.warn("mayar: could not read the paid transaction", { transactionId: id, code: isProviderError(err) ? err.code : "unknown" });
				return undefined;
			}
		}
		return undefined;
	}

	async verifyWebhook(rt: ProviderRuntime, webhook: RawWebhook): Promise<WebhookVerdict> {
		return verifyMayarWebhook(rt.credentials.webhookToken, webhook);
	}

	parseWebhook(rt: ProviderRuntime, webhook: RawWebhook): PaymentWebhookEvent {
		return parseMayarWebhook(webhook, this.settings(rt).descriptionMarker);
	}

	/**
	 * Closes an unpaid invoice so the buyer can no longer pay it (FaRaQueen audit L4). Mayar answers some status
	 * actions with HTTP 200 and `messages: "failed"`; that is reported as a conflict.
	 */
	async cancelInvoice(rt: ProviderRuntime, invoiceId: string): Promise<void> {
		const s = this.settings(rt);
		const id = encodeURIComponent(invoiceId);
		let env: MayarEnvelope;
		try {
			env = await mayarRequest(rt, s, `/invoices/${id}/close`, { method: "POST" });
		} catch (err) {
			if (!isProviderError(err) || err.code !== "not_found") throw err;
			env = await mayarRequest(rt, s, `/products/${id}/close`, { method: "POST" });
		}
		const outcome = String(env.messages ?? env.message ?? "").toLowerCase();
		if (outcome === "failed") throw new ProviderError(PROVIDER, "conflict", `Mayar did not close invoice ${invoiceId}`, { status: 200 });
	}

	async listActualFees(rt: ProviderRuntime, range: { from: string; to: string; cursor?: string }): Promise<{ fees: ActualFee[]; cursor?: string }> {
		const s = this.settings(rt);
		const env = await mayarRequest(rt, s, "/transactions", {
			query: { limit: 50, startAt: range.from, endAt: range.to, startingAfter: range.cursor },
		});
		const out: { fees: ActualFee[]; cursor?: string } = { fees: parseMayarTransactions(env) };
		if (env.hasMore && typeof env.nextStartingAfter === "string" && env.nextStartingAfter) out.cursor = env.nextStartingAfter;
		return out;
	}

	estimateFee(rt: ProviderRuntime, input: { amount: Money; method?: PaymentMethodFamily }): { total: Money; basis: MessageKey } {
		const plan = this.settings(rt).feePlan;
		const { total, row } = estimateMayarFee(input.amount.amount, input.method ?? "other", plan);
		return {
			total: { amount: total, currency: input.amount.currency },
			basis: { key: "mayar.fee.estimate", params: { plan, channel: row.channel, percent: row.pct, flat: row.flat } },
		};
	}
}

/** A Mayar provider. One instance serves every request: it keeps no state. */
export function createMayarProvider(opts: MayarProviderOptions = {}): MayarPaymentProvider {
	return new MayarPaymentProvider(opts);
}
