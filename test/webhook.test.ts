/**
 * Mayar webhooks at the adapter boundary. Ported from FaRaQueen payment-webhook.test.ts: the parts that belong to the
 * adapter (token check, stable event ids for replays, the body is only a hint), while recording, queueing and marking
 * orders paid stay in core.
 */
import { describe, expect, it } from "vitest";
import type { RawWebhook } from "emdash-niaga-commerce-contracts";
import { sampleInvoiceInput } from "emdash-niaga-commerce-contracts/testing";
import { createMayarProvider } from "../src/index.js";
import { WEBHOOK_TOKEN, fakeMayar } from "./fake-mayar.js";
import { KANTORSAKU_PAYMENT, PAYMENT_RECEIVED, PAYMENT_REMINDER, TESTING_PAYLOAD } from "./fixtures.js";

const MARKER = "faraqueen-order:";
const mayar = createMayarProvider();

const delivery = (body: unknown, headers: Record<string, string> = { "x-callback-token": WEBHOOK_TOKEN }, receivedAt = "2026-12-02T03:00:00.000Z"): RawWebhook => ({
	rawBody: typeof body === "string" ? body : JSON.stringify(body),
	headers: { "content-type": "application/json", ...headers },
	url: "https://store.example/api/webhooks/mayar",
	receivedAt,
});

const rt = (settings: Record<string, unknown> = { descriptionMarker: MARKER }) => fakeMayar().runtime({ settings });

describe("token verification", () => {
	it("rejects a delivery with a wrong token or none (FaRaQueen: 401 bad token)", async () => {
		expect(await mayar.verifyWebhook(rt(), delivery(PAYMENT_RECEIVED(), { "x-callback-token": "wrong" }))).toEqual({ ok: false, reason: "bad_signature" });
		expect(await mayar.verifyWebhook(rt(), delivery(PAYMENT_RECEIVED(), {}))).toEqual({ ok: false, reason: "missing_signature" });
	});

	it("accepts the token in every place Mayar has been seen to send it", async () => {
		const places: [Record<string, string>, unknown][] = [
			[{ "x-callback-token": WEBHOOK_TOKEN }, PAYMENT_RECEIVED()],
			[{ "x-mayar-token": WEBHOOK_TOKEN }, PAYMENT_RECEIVED()],
			[{ "x-webhook-token": WEBHOOK_TOKEN }, PAYMENT_RECEIVED()],
			[{ authorization: `Bearer ${WEBHOOK_TOKEN}` }, PAYMENT_RECEIVED()],
			[{}, PAYMENT_RECEIVED({}, { token: WEBHOOK_TOKEN })],
			[{}, PAYMENT_RECEIVED({}, { callbackToken: WEBHOOK_TOKEN })],
		];
		for (const [headers, body] of places) expect(await mayar.verifyWebhook(rt(), delivery(body, headers))).toEqual({ ok: true, trust: "token" });
	});

	it("accepts the right token even when another place carries a wrong one", async () => {
		const wh = delivery(PAYMENT_RECEIVED({}, {}), { "x-callback-token": "stale", "x-mayar-token": WEBHOOK_TOKEN });
		expect(await mayar.verifyWebhook(rt(), wh)).toEqual({ ok: true, trust: "token" });
	});

	it("refuses everything while no webhook token is configured", async () => {
		const noToken = fakeMayar().runtime({ credentials: { apiKey: "k" } });
		expect(await mayar.verifyWebhook(noToken, delivery(PAYMENT_RECEIVED()))).toEqual({ ok: false, reason: "not_configured" });
	});

	it("declares the token headers so core's webhook route passes them through", () => {
		expect(mayar.webhookHeaders).toEqual(["x-callback-token", "x-mayar-token", "x-webhook-token", "authorization"]);
	});
});

describe("replays", () => {
	it("a replayed delivery keeps its event id, so core records it once (FaRaQueen: second delivery is 'duplicate')", async () => {
		const first = delivery(PAYMENT_RECEIVED());
		const replay = delivery(PAYMENT_RECEIVED(), undefined, "2026-12-02T03:05:00.000Z");
		expect(await mayar.verifyWebhook(rt(), replay)).toEqual({ ok: true, trust: "token" });
		const a = mayar.parseWebhook(rt(), first);
		const b = mayar.parseWebhook(rt(), replay);
		expect(a.eventId).toBe("payment.received:fake-fq-txn-0000");
		expect(b.eventId).toBe(a.eventId);
	});

	it("a new delivery for the same payment gets its own event id but the same invoice and order hints", () => {
		const a = mayar.parseWebhook(rt(), delivery(PAYMENT_RECEIVED()));
		const b = mayar.parseWebhook(rt(), delivery(PAYMENT_RECEIVED({ id: "another-delivery" })));
		expect(b.eventId).not.toBe(a.eventId);
		expect(b).toMatchObject({ type: "payment.updated", invoiceId: "6675fae7-0000-4ba1-89cc-000000000001", orderCode: "NG-261202-TEST" });
	});

	it("a body without any id falls back to a hash of the raw bytes, stable across retries", () => {
		const raw = JSON.stringify({ event: "payment.received", data: { productDescription: `${MARKER}NG-1 x` } });
		const a = mayar.parseWebhook(rt(), delivery(raw));
		expect(a.eventId).toMatch(/^payment\.received:[0-9a-f]{16}$/);
		expect(mayar.parseWebhook(rt(), delivery(raw, undefined, "2026-12-03T00:00:00.000Z")).eventId).toBe(a.eventId);
	});

	it("does not trust the body: a replayed 'paid' delivery for an unpaid invoice reads back as open", async () => {
		const api = fakeMayar();
		const r = api.runtime({ settings: { descriptionMarker: MARKER } });
		const inv = await mayar.createInvoice(r, sampleInvoiceInput());
		const event = mayar.parseWebhook(r, delivery(PAYMENT_RECEIVED({ productId: inv.invoiceId })));
		expect(event).toMatchObject({ type: "payment.updated", invoiceId: inv.invoiceId, statusHint: "paid" });
		expect((await mayar.getPayment(r, inv.invoiceId)).status).toBe("open");
		api.pay(inv.invoiceId);
		expect((await mayar.getPayment(r, inv.invoiceId)).status).toBe("paid");
	});
});

describe("parsing", () => {
	it("maps payment.received to payment.updated with the invoice id, the order code and a paid hint", () => {
		expect(mayar.parseWebhook(rt(), delivery(PAYMENT_RECEIVED()))).toEqual({
			type: "payment.updated",
			eventId: "payment.received:fake-fq-txn-0000",
			invoiceId: "6675fae7-0000-4ba1-89cc-000000000001",
			orderCode: "NG-261202-TEST",
			statusHint: "paid",
		});
	});

	it("prefers the order code from extraData over the one in the description", () => {
		const e = mayar.parseWebhook(rt(), delivery(PAYMENT_RECEIVED({ extraData: { orderCode: "FQ-FROM-EXTRA" } })));
		expect(e).toMatchObject({ orderCode: "FQ-FROM-EXTRA" });
	});

	it("ignores another app's payment on a shared account (KantorSaku, no marker)", () => {
		expect(mayar.parseWebhook(rt(), delivery(KANTORSAKU_PAYMENT))).toEqual({
			type: "ignored",
			eventId: "payment.received:fake-ks-txn-0000",
			providerEventType: "payment.received (no marker)",
		});
	});

	it("takes every payment on a dedicated account (no marker set)", () => {
		expect(mayar.parseWebhook(rt({}), delivery(KANTORSAKU_PAYMENT))).toMatchObject({ type: "payment.updated", invoiceId: "fake-ks-payment-link-0000" });
	});

	it("maps the dashboard test, reminders, unknown events and broken JSON", () => {
		expect(mayar.parseWebhook(rt(), delivery(TESTING_PAYLOAD))).toEqual({ type: "test", eventId: "testing:123456789" });
		expect(mayar.parseWebhook(rt(), delivery(PAYMENT_REMINDER))).toEqual({
			type: "reminder",
			eventId: "payment.reminder:fake-fq-reminder-0000",
			invoiceId: "6675fae7-0000-4ba1-89cc-000000000001",
			orderCode: "NG-261202-TEST",
		});
		expect(mayar.parseWebhook(rt(), delivery({ event: "membership.memberExpired", data: { id: "m1", note: MARKER } }))).toEqual({
			type: "ignored",
			eventId: "membership.memberExpired:m1",
			providerEventType: "membership.memberExpired",
		});
		expect(mayar.parseWebhook(rt(), delivery("{not json"))).toMatchObject({ type: "ignored", providerEventType: "invalid_json" });
	});

	it("reads the documented `event.received` key and a boolean status", () => {
		const e = mayar.parseWebhook(rt({}), delivery({ "event.received": "payment.received", data: { id: "t-9", status: true, productId: "inv-9" } }));
		expect(e).toEqual({ type: "payment.updated", eventId: "payment.received:t-9", invoiceId: "inv-9", statusHint: "paid" });
	});
});
