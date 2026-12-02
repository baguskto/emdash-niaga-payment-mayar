/**
 * Mayar webhooks. Mayar signs nothing: it sends the callback token configured in its dashboard, and its docs do not
 * pin down where. Production integrations on the shared account (KantorSaku, FaRaQueen, the webhook router) have seen
 * it in the `x-callback-token`, `x-mayar-token` or `x-webhook-token` header, as `Authorization: Bearer`, or as `token`
 * or `callbackToken` in the body. Any of those places is accepted, compared in constant time.
 *
 * The token proves the sender, not the body, and there is no timestamp or nonce, so a delivery can be replayed. Hence
 * `trust: "token"`: the event is a trigger only. Core records it once by event id and re-reads the invoice with
 * `getPayment` before anything changes, so a replayed or edited "paid" body cannot mark an order paid.
 */
import { constantTimeEqual, stableHash } from "emdash-niaga-commerce-contracts";
import type { PaymentStatus, PaymentWebhookEvent, RawWebhook, WebhookVerdict } from "emdash-niaga-commerce-contracts";

export const MAYAR_WEBHOOK_HEADERS = ["x-callback-token", "x-mayar-token", "x-webhook-token", "authorization"];

type Json = Record<string, unknown>;

function parseBody(raw: string): Json | null {
	try {
		const v = JSON.parse(raw) as unknown;
		return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
	} catch {
		return null;
	}
}

/** Every place a Mayar delivery may carry the callback token. */
export function tokenCandidates(webhook: RawWebhook): string[] {
	const h = webhook.headers;
	const body = parseBody(webhook.rawBody);
	const bearer = h.authorization?.replace(/^Bearer\s+/i, "");
	return [h["x-callback-token"], h["x-mayar-token"], h["x-webhook-token"], bearer, body?.token, body?.callbackToken].filter(
		(v): v is string => typeof v === "string" && v.length > 0,
	);
}

export function verifyMayarWebhook(token: string | undefined, webhook: RawWebhook): WebhookVerdict {
	if (!token) return { ok: false, reason: "not_configured" };
	const candidates = tokenCandidates(webhook);
	if (!candidates.length) return { ok: false, reason: "missing_signature" };
	// Compare against every candidate (no early exit) so timing does not reveal which place matched.
	let ok = false;
	for (const c of candidates) ok = constantTimeEqual(c, token) || ok;
	return ok ? { ok: true, trust: "token" } : { ok: false, reason: "bad_signature" };
}

/** Every string anywhere in the payload, as the shared webhook router collects them. */
export function collectStrings(value: unknown, out = new Set<string>(), depth = 0): Set<string> {
	if (depth > 20 || value == null) return out;
	if (typeof value === "string") out.add(value);
	else if (Array.isArray(value)) for (const v of value) collectStrings(v, out, depth + 1);
	else if (typeof value === "object") for (const v of Object.values(value as Json)) collectStrings(v, out, depth + 1);
	return out;
}

/** True when some string in the payload contains the marker (the router's rule, byte for byte). */
export function carriesMarker(payload: unknown, marker: string): boolean {
	if (!marker) return true;
	for (const s of collectStrings(payload)) if (s.includes(marker)) return true;
	return false;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The order code from `<marker><orderCode> ...` in the echoed invoice description. */
export function orderCodeFromDescription(description: unknown, marker: string): string | undefined {
	if (typeof description !== "string" || !marker) return undefined;
	return new RegExp(`${escapeRegExp(marker)}(\\S+)`).exec(description)?.[1];
}

const asId = (v: unknown): string | undefined => (typeof v === "string" && v ? v : typeof v === "number" ? String(v) : undefined);

/**
 * Maps a verified delivery. `eventId` is `<event>:<data.id>` (falling back to the transaction id, then a hash of the
 * raw body), stable across Mayar's retries of the same delivery; core prefixes the provider id, which gives FaRaQueen's
 * `mayar:payment.received:<id>` keys. With a marker set, deliveries that do not carry it belong to another app on the
 * shared account and are ignored.
 */
export function parseMayarWebhook(webhook: RawWebhook, marker: string): PaymentWebhookEvent {
	const body = parseBody(webhook.rawBody);
	if (!body) return { type: "ignored", eventId: `invalid:${stableHash(webhook.rawBody)}`, providerEventType: "invalid_json" };
	const type = String(body.event ?? body["event.received"] ?? body.type ?? "unknown");
	const data = (body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data : {}) as Json;
	const ext = asId(data.id) ?? asId(data.transactionId) ?? asId(data.invoiceId) ?? stableHash(webhook.rawBody);
	const eventId = `${type}:${ext}`;

	// Mayar's dashboard "test webhook" sends event "testing" with demo data and no marker.
	if (type === "testing" || type === "test") return { type: "test", eventId };
	if (!carriesMarker(body, marker)) return { type: "ignored", eventId, providerEventType: `${type} (no marker)` };

	const extra = (data.extraData && typeof data.extraData === "object" ? data.extraData : {}) as Json;
	const invoiceId = asId(data.invoiceId) ?? asId(data.paymentLinkId) ?? asId(data.productId);
	const orderCode = asId(extra.orderCode) ?? asId(extra.noCustomer) ?? orderCodeFromDescription(data.productDescription, marker);

	if (type === "payment.received") {
		const event: PaymentWebhookEvent & { type: "payment.updated" } = { type: "payment.updated", eventId };
		if (invoiceId) event.invoiceId = invoiceId;
		if (orderCode) event.orderCode = orderCode;
		const status = String(data.status ?? data.transactionStatus ?? "").toLowerCase();
		const hint: PaymentStatus | undefined = data.status === true || ["success", "paid", "settled"].includes(status) ? "paid" : undefined;
		if (hint) event.statusHint = hint;
		return event;
	}
	if (type === "payment.reminder") {
		const event: PaymentWebhookEvent & { type: "reminder" } = { type: "reminder", eventId };
		if (invoiceId) event.invoiceId = invoiceId;
		if (orderCode) event.orderCode = orderCode;
		return event;
	}
	return { type: "ignored", eventId, providerEventType: type };
}
