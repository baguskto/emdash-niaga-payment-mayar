import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderError, type ProviderRuntime } from "emdash-niaga-commerce-contracts";
import { createFakeRuntime, sampleInvoiceInput } from "emdash-niaga-commerce-contracts/testing";
import { createMayarProvider } from "../src/index.js";
import { API_KEY, PRODUCTION, SANDBOX, WEBHOOK_TOKEN, fakeMayar } from "./fake-mayar.js";
import { CREATE_RESPONSE, INVOICE_DETAIL } from "./fixtures.js";

const MARKER = "faraqueen-order:";
const mayar = createMayarProvider();

afterEach(() => vi.unstubAllGlobals());

describe("Mayar invoices on the shared merchant account (ported from FaRaQueen go-live.test.ts)", () => {
	it("starts every invoice description with the router marker and the order code", async () => {
		const api = fakeMayar({ base: PRODUCTION });
		const rt = api.runtime({ settings: { descriptionMarker: MARKER } });
		await mayar.createInvoice(
			rt,
			sampleInvoiceInput({ orderCode: "FQ-261130-ABCD", description: "Pesanan FQ-261130-ABCD di faraqueen.id", returnUrl: "https://store.example/pesanan/FQ-261130-ABCD?t=tok" }),
		);
		expect(MARKER).toBe("faraqueen-order:"); // byte-identical with FARAQUEEN_MARKER in mayar-webhook-router
		expect(rt.calls).toHaveLength(1);
		expect(rt.calls[0]?.url).toBe("https://api.mayar.id/hl/v2/invoices/create");
		const body = rt.calls[0]?.json as Record<string, string>;
		expect(body.description).toBe("faraqueen-order:FQ-261130-ABCD Pesanan FQ-261130-ABCD di faraqueen.id");
		expect(body.description?.startsWith("faraqueen-order:FQ-261130-ABCD ")).toBe(true);
		expect(body.redirectUrl).toBe("https://store.example/pesanan/FQ-261130-ABCD?t=tok");
	});

	it("takes the marker from astro.config options when the admin form leaves it empty, and the form wins otherwise", async () => {
		const api = fakeMayar();
		const fromOptions = createMayarProvider({ defaults: { descriptionMarker: "shop-a:" } });
		expect((fromOptions.invoiceBody(api.runtime(), sampleInvoiceInput()) as { description: string }).description).toBe("shop-a:NG-261202-TEST Order NG-261202-TEST");
		const rt = api.runtime({ settings: { descriptionMarker: "shop-b:" } });
		expect((fromOptions.invoiceBody(rt, sampleInvoiceInput()) as { description: string }).description).toBe("shop-b:NG-261202-TEST Order NG-261202-TEST");
	});

	it("sends no marker on a dedicated account", async () => {
		const body = mayar.invoiceBody(fakeMayar().runtime(), sampleInvoiceInput()) as { description: string };
		expect(body.description).toBe("Order NG-261202-TEST");
	});
});

describe("create invoice", () => {
	it("maps the order to Mayar's invoice body and returns the hosted page", async () => {
		const api = fakeMayar();
		const rt = api.runtime();
		const created = await mayar.createInvoice(
			rt,
			sampleInvoiceInput({
				lines: [
					{ description: "Bailey Cardi Rajut (Hitam, Reguler)", quantity: 2, unitPrice: { amount: 36366, currency: "IDR" }, kind: "product" },
					{ description: "JNE REG", quantity: 1, unitPrice: { amount: 12000, currency: "IDR" }, kind: "shipping" },
					{ description: "Voucher CARD5", quantity: 1, unitPrice: { amount: -5000, currency: "IDR" }, kind: "discount" },
				],
				amount: { amount: 79732, currency: "IDR" },
				metadata: { channel: "web" },
			}),
		);
		expect(created).toEqual({
			invoiceId: "inv-1",
			transactionId: "trx-1",
			paymentUrl: "https://baguskto.myr.id/invoices/inv-1",
			expiresAt: "2026-12-02T04:00:00.000Z",
			raw: CREATE_RESPONSE("inv-1", "trx-1").data,
		});
		expect(rt.calls[0]).toMatchObject({ method: "POST", url: `${SANDBOX}/invoices/create`, headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json" } });
		expect(rt.calls[0]?.json).toEqual({
			name: "Siti Aminah",
			email: "siti@example.com",
			mobile: "6281234567890",
			redirectUrl: "https://store.example/orders/NG-261202-TEST?t=token",
			description: "Order NG-261202-TEST",
			expiredAt: "2026-12-02T04:00:00.000Z",
			items: [
				{ description: "Bailey Cardi Rajut (Hitam, Reguler)", quantity: 2, rate: 36366 },
				{ description: "JNE REG", quantity: 1, rate: 12000 },
				{ description: "Voucher CARD5", quantity: 1, rate: -5000 },
			],
			extraData: { channel: "web", orderCode: "NG-261202-TEST", noCustomer: "NG-261202-TEST", idempotencyKey: "NG-261202-TEST:1" },
		});
	});

	it("gives buyers without email a placeholder, as FaRaQueen does (<phone>@pembeli.faraqueen.id)", () => {
		const input = sampleInvoiceInput({ customer: { name: "Siti", phone: "+6281234567890" } });
		const withDomain = fakeMayar().runtime({ settings: { fallbackEmailDomain: "pembeli.faraqueen.id" } });
		expect((mayar.invoiceBody(withDomain, input) as { email: string }).email).toBe("6281234567890@pembeli.faraqueen.id");
		expect((mayar.invoiceBody(fakeMayar().runtime(), input) as { email: string }).email).toBe("6281234567890@buyer.store.example");
	});

	it("refuses foreign currency, lines that do not add up, and a zero total before calling Mayar", async () => {
		const api = fakeMayar();
		const rt = api.runtime();
		await expect(mayar.createInvoice(rt, sampleInvoiceInput({ amount: { amount: 48366, currency: "USD" } }))).rejects.toMatchObject({ code: "invalid_request" });
		await expect(mayar.createInvoice(rt, sampleInvoiceInput({ amount: { amount: 1, currency: "IDR" } }))).rejects.toMatchObject({ code: "invalid_request" });
		await expect(
			mayar.createInvoice(rt, sampleInvoiceInput({ amount: { amount: 0, currency: "IDR" }, lines: [{ description: "x", quantity: 1, unitPrice: { amount: 0, currency: "IDR" }, kind: "product" }] })),
		).rejects.toMatchObject({ code: "invalid_request" });
		expect(rt.calls).toHaveLength(0);
	});

	it("uses the sandbox host by default, production on request, and an override when set", async () => {
		const host = async (settings: Record<string, unknown>) => {
			const rt = createFakeRuntime({ credentials: { apiKey: API_KEY }, fallback: () => ({ json: CREATE_RESPONSE("inv-x", "trx-x") }), settings });
			await mayar.createInvoice(rt, sampleInvoiceInput());
			return rt.calls[0]?.url;
		};
		expect(await host({})).toBe("https://api.mayar.io/hl/v2/invoices/create");
		expect(await host({ mode: "production" })).toBe("https://api.mayar.id/hl/v2/invoices/create");
		expect(await host({ mode: "production", apiBaseUrl: "https://proxy.example/mayar/hl/v2/" })).toBe("https://proxy.example/mayar/hl/v2/invoices/create");
	});
});

describe("errors", () => {
	const answering = (status: number, json: unknown, headers: Record<string, string> = {}) =>
		createFakeRuntime({ credentials: { apiKey: API_KEY }, fallback: () => ({ status, json, headers }) });

	it("maps Mayar's answers to typed, retry-aware errors without the key", async () => {
		const cases: [number, unknown, string, boolean][] = [
			[401, { statusCode: 401, messages: "Unauthorized" }, "unauthorized", false],
			[400, { statusCode: 400, messages: "Payment method \"qris\" is not available or disabled" }, "invalid_request", false],
			[404, { statusCode: 404, messages: "Not Found" }, "not_found", false],
			[429, { statusCode: 429, messages: "Too Many Requests" }, "rate_limited", true],
			[502, { statusCode: 502, messages: "Bad Gateway" }, "upstream_unavailable", true],
		];
		for (const [status, json, code, retryable] of cases) {
			const err = await mayar.getPayment(answering(status, json), "inv-1").catch((e: unknown) => e);
			expect(err).toBeInstanceOf(ProviderError);
			expect(err).toMatchObject({ provider: "mayar", code, options: { status, retryable } });
			expect(String((err as Error).message)).not.toContain(API_KEY);
		}
	});

	it("treats a non-200 statusCode in an HTTP 200 body as the error it reports", async () => {
		await expect(mayar.getPayment(answering(200, { statusCode: 404, messages: "Not Found" }), "inv-1")).rejects.toMatchObject({ code: "not_found", options: { status: 404 } });
	});

	it("passes Retry-After on a 429 and scrubs the key from vendor text", async () => {
		const err = (await mayar.getPayment(answering(429, { statusCode: 429, messages: `slow down ${API_KEY}` }, { "retry-after": "30" }), "inv-1").catch((e: unknown) => e)) as ProviderError;
		expect(err.options.details).toEqual({ retryAfter: "30" });
		expect(err.message).not.toContain(API_KEY);
		expect(err.message).toContain("[redacted]");
	});

	it("reports a network failure as retryable and a missing key as not configured", async () => {
		const offline = createFakeRuntime({ credentials: { apiKey: API_KEY }, fallback: () => Promise.reject(new TypeError("fetch failed")) });
		await expect(mayar.getPayment(offline, "inv-1")).rejects.toMatchObject({ code: "upstream_unavailable", options: { retryable: true } });
		await expect(mayar.getPayment(createFakeRuntime(), "inv-1")).rejects.toMatchObject({ code: "not_configured" });
	});
});

describe("status re-check", () => {
	it("an open invoice reads as open, with the amount Mayar holds", async () => {
		const api = fakeMayar();
		const rt = api.runtime();
		const inv = await mayar.createInvoice(rt, sampleInvoiceInput());
		const snap = await mayar.getPayment(rt, inv.invoiceId);
		expect(snap).toMatchObject({ invoiceId: "inv-1", status: "open", amount: { amount: 48366, currency: "IDR" }, transactionId: "trx-1" });
		expect(snap.method).toBeUndefined();
		expect(JSON.stringify(snap.raw)).not.toContain("siti@example.com");
	});

	it("a paid invoice reads as paid, with the method and time from the transaction", async () => {
		const api = fakeMayar();
		const rt = api.runtime();
		const inv = await mayar.createInvoice(rt, sampleInvoiceInput());
		api.pay(inv.invoiceId, "VA_BCA");
		expect(await mayar.getPayment(rt, inv.invoiceId)).toMatchObject({
			status: "paid",
			amount: { amount: 48366, currency: "IDR" },
			method: { family: "virtual_account", channel: "VA_BCA" },
			paidAt: "2026-12-02T02:10:00.000Z",
			transactionId: "trx-1",
		});
		expect(rt.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
			"POST /hl/v2/invoices/create",
			"GET /hl/v2/invoices/inv-1",
			"GET /hl/v2/transactions/trx-1",
		]);
	});

	it("reports the amount Mayar charged, so core can catch a mismatch (FaRaQueen payment-webhook.test.ts)", async () => {
		const api = fakeMayar();
		const rt = api.runtime();
		const inv = await mayar.createInvoice(rt, sampleInvoiceInput());
		api.pay(inv.invoiceId, "QRIS", 1000);
		expect(await mayar.getPayment(rt, inv.invoiceId)).toMatchObject({ status: "paid", amount: { amount: 1000, currency: "IDR" } });
	});

	it("stays paid without a method when the transaction lookup fails", async () => {
		const api = fakeMayar({ transactionStatus: 503 });
		const rt = api.runtime();
		const inv = await mayar.createInvoice(rt, sampleInvoiceInput());
		api.pay(inv.invoiceId);
		const snap = await mayar.getPayment(rt, inv.invoiceId);
		expect(snap.status).toBe("paid");
		expect(snap.method).toBeUndefined();
		expect(rt.logs.map((l) => l.message)).toContain("mayar: could not read the paid transaction");
	});

	it("maps Mayar's closed status to cancelled before the expiry and expired after it, and unknown words to open", async () => {
		const at = (status: string, expiredAt: number) => createFakeRuntime({ credentials: { apiKey: API_KEY }, fallback: () => ({ json: INVOICE_DETAIL({ status, expiredAt }) }) });
		const before = Date.parse("2026-12-02T04:00:00.000Z");
		const after = Date.parse("2026-12-02T02:00:00.000Z");
		expect((await mayar.getPayment(at("closed", before), "inv")).status).toBe("cancelled");
		expect((await mayar.getPayment(at("closed", after), "inv")).status).toBe("expired");
		expect((await mayar.getPayment(at("expired", before), "inv")).status).toBe("expired");
		expect((await mayar.getPayment(at("whatever", before), "inv")).status).toBe("open");
	});

	it("works with the global fetch handed over as rt.fetch (Workers' Illegal invocation, FaRaQueen providers.test.ts)", async () => {
		const calls: string[] = [];
		const strict = function (this: unknown, input: string) {
			if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
			calls.push(String(input));
			return Promise.resolve(new Response(JSON.stringify({ statusCode: 200, data: { id: "inv_1", status: "unpaid", amount: 1000 } }), { status: 200 }));
		};
		vi.stubGlobal("fetch", strict);
		const rt: ProviderRuntime = { ...createFakeRuntime({ credentials: { apiKey: API_KEY } }), fetch: globalThis.fetch };
		await expect(mayar.getPayment(rt, "inv_1")).resolves.toMatchObject({ status: "open", amount: { amount: 1000 } });
		expect(calls).toHaveLength(1);
	});
});

describe("close invoice", () => {
	it("closes through POST /invoices/{id}/close", async () => {
		const api = fakeMayar({ closeVia: "invoices" });
		const rt = api.runtime();
		const inv = await mayar.createInvoice(rt, sampleInvoiceInput());
		await mayar.cancelInvoice(rt, inv.invoiceId);
		expect(api.closed).toEqual(["/hl/v2/invoices/inv-1/close"]);
		expect((await mayar.getPayment(rt, inv.invoiceId)).status).toBe("cancelled");
	});

	it("falls back to POST /products/{id}/close when the invoice route does not exist", async () => {
		const api = fakeMayar({ closeVia: "products" });
		const rt = api.runtime();
		const inv = await mayar.createInvoice(rt, sampleInvoiceInput());
		await mayar.cancelInvoice(rt, inv.invoiceId);
		expect(api.closed).toEqual(["/hl/v2/products/inv-1/close"]);
	});

	it("reports Mayar's HTTP 200 \"failed\" answer as a conflict, and an unknown invoice as not found", async () => {
		const api = fakeMayar({ closeOutcome: "failed" });
		const rt = api.runtime();
		const inv = await mayar.createInvoice(rt, sampleInvoiceInput());
		await expect(mayar.cancelInvoice(rt, inv.invoiceId)).rejects.toMatchObject({ code: "conflict" });
		await expect(mayar.cancelInvoice(rt, "inv-404")).rejects.toMatchObject({ code: "not_found" });
	});
});

describe("refunds", () => {
	it("are not offered through an API: Mayar has none, so refunds are manual and recorded by core", () => {
		expect(mayar.capabilities.refunds).toBe("manual");
		expect(mayar.capabilities.partialRefunds).toBe(false);
		expect("refund" in mayar).toBe(false);
	});
});

describe("connection check", () => {
	it("answers ok with the mode, or the error code, and never throws", async () => {
		expect(await mayar.checkConnection(fakeMayar().runtime())).toEqual({ ok: true, mode: "sandbox", message: { key: "mayar.connection.ok" } });
		expect(await mayar.checkConnection(fakeMayar({ base: PRODUCTION }).runtime())).toMatchObject({ ok: true, mode: "live" });
		expect(await mayar.checkConnection(fakeMayar().runtime({ credentials: { apiKey: "wrong-key-000", webhookToken: WEBHOOK_TOKEN } }))).toEqual({
			ok: false,
			mode: "sandbox",
			message: { key: "mayar.connection.unauthorized" },
		});
		expect(await mayar.checkConnection(createFakeRuntime())).toMatchObject({ ok: false, message: { key: "mayar.connection.not_configured" } });
	});
});
