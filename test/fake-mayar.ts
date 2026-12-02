/**
 * A fake Mayar Headless API v2 on the contracts package's fake runtime: it keeps invoices, answers the endpoints the
 * provider uses with the recorded shapes, and checks the Bearer key like Mayar does. No network is ever used.
 */
import { createFakeRuntime, type FakeReply, type FakeRoute, type FakeRuntime, type RecordedRequest } from "emdash-niaga-commerce-contracts/testing";
import { CREATE_RESPONSE, INVOICE_DETAIL, MAYAR_PAGE, TRANSACTION_DETAIL } from "./fixtures.js";

/** Fixture credentials, not real secrets. */
export const API_KEY = "fixture-mayar-api-key-0000";
export const WEBHOOK_TOKEN = "fixture-mayar-webhook-token";

export const SANDBOX = "https://api.mayar.io/hl/v2";
export const PRODUCTION = "https://api.mayar.id/hl/v2";

interface FakeInvoice {
	id: string;
	transactionId: string;
	body: Record<string, unknown>;
	status: string;
	paid?: { method: string; amount?: number };
}

export interface FakeMayarOptions {
	base?: string;
	/** Which close endpoint exists: the official CLI's (`invoices`) or the docs' (`products`). Default both. */
	closeVia?: "invoices" | "products" | "both";
	/** Answer of the close action: Mayar sometimes says HTTP 200 with messages "failed". */
	closeOutcome?: "success" | "failed";
	/** Transaction-detail failure to test the best-effort method lookup. */
	transactionStatus?: number;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function fakeMayar(opts: FakeMayarOptions = {}) {
	const base = opts.base ?? SANDBOX;
	const invoices = new Map<string, FakeInvoice>();
	const closed: string[] = [];
	let seq = 0;
	let transactionsPage: unknown = MAYAR_PAGE;

	const unauthorized: FakeReply = { status: 401, json: { statusCode: 401, messages: "Unauthorized" } };
	const notFound: FakeReply = { status: 404, json: { statusCode: 404, messages: "Not Found" } };
	const authed = (fn: (req: RecordedRequest, id: string) => FakeReply) => (req: RecordedRequest): FakeReply => {
		if (req.headers.authorization !== `Bearer ${API_KEY}`) return unauthorized;
		const id = decodeURIComponent(/\/(?:invoices|transactions|products)\/([^/?]+)/.exec(req.url)?.[1] ?? "");
		return fn(req, id);
	};
	const byTransaction = (trx: string) => [...invoices.values()].find((i) => i.transactionId === trx);

	const close = (req: RecordedRequest, id: string): FakeReply => {
		const inv = invoices.get(id);
		if (!inv) return notFound;
		closed.push(`${new URL(req.url).pathname}`);
		if ((opts.closeOutcome ?? "success") === "failed") return { json: { statusCode: 200, messages: "failed" } };
		inv.status = "closed";
		return { json: { statusCode: 200, messages: "success" } };
	};

	const routes: FakeRoute[] = [
		{
			method: "POST",
			url: `${base}/invoices/create`,
			reply: authed((req) => {
				seq += 1;
				const inv: FakeInvoice = { id: `inv-${seq}`, transactionId: `trx-${seq}`, body: req.json as Record<string, unknown>, status: "unpaid" };
				invoices.set(inv.id, inv);
				return { json: CREATE_RESPONSE(inv.id, inv.transactionId) };
			}),
		},
		{
			method: "GET",
			url: new RegExp(`^${esc(base)}/invoices/[^/?]+$`),
			reply: authed((_req, id) => {
				const inv = invoices.get(id);
				if (!inv) return notFound;
				const amount = (inv.body.items as { quantity: number; rate: number }[]).reduce((t, i) => t + i.quantity * i.rate, 0);
				return {
					json: INVOICE_DETAIL({
						id: inv.id,
						amount: inv.paid?.amount ?? amount,
						status: inv.status,
						transactionId: inv.transactionId,
						transactions: [{ id: inv.transactionId, extraData: inv.body.extraData }],
						paymentLinkId: inv.id,
					}),
				};
			}),
		},
		{
			method: "GET",
			url: new RegExp(`^${esc(base)}/transactions/[^/?]+$`),
			reply: authed((_req, id) => {
				if (opts.transactionStatus) return { status: opts.transactionStatus, json: { statusCode: opts.transactionStatus, messages: "error" } };
				const inv = byTransaction(id);
				if (!inv) return notFound;
				return { json: TRANSACTION_DETAIL({ id, status: inv.paid ? "paid" : "created", paymentMethod: inv.paid?.method ?? null }) };
			}),
		},
		{ method: "GET", url: new RegExp(`^${esc(base)}/transactions(\\?.*)?$`), reply: authed(() => ({ json: transactionsPage })) },
		{ method: "GET", url: `${base}/payment-channels`, reply: authed(() => ({ json: { statusCode: 200, messages: "success", data: null } })) },
	];
	if ((opts.closeVia ?? "both") !== "products") routes.push({ method: "POST", url: new RegExp(`^${esc(base)}/invoices/[^/?]+/close$`), reply: authed(close) });
	else routes.push({ method: "POST", url: new RegExp(`^${esc(base)}/invoices/[^/?]+/close$`), reply: authed(() => notFound) });
	if ((opts.closeVia ?? "both") !== "invoices") routes.push({ method: "POST", url: new RegExp(`^${esc(base)}/products/[^/?]+/close$`), reply: authed(close) });

	return {
		invoices,
		closed,
		/** The buyer pays (optionally another amount, to test a mismatch). */
		pay(invoiceId: string, method = "QRIS", amount?: number) {
			const inv = invoices.get(invoiceId);
			if (!inv) throw new Error(`no invoice ${invoiceId}`);
			inv.status = "paid";
			inv.paid = amount === undefined ? { method } : { method, amount };
		},
		setTransactionsPage(page: unknown) {
			transactionsPage = page;
		},
		runtime(over: { settings?: Record<string, unknown>; credentials?: Record<string, string> } = {}): FakeRuntime {
			return createFakeRuntime({
				routes,
				credentials: over.credentials ?? { apiKey: API_KEY, webhookToken: WEBHOOK_TOKEN },
				settings: { mode: base === PRODUCTION ? "production" : "sandbox", ...over.settings },
			});
		},
	};
}
