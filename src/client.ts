/**
 * Minimal client for Mayar Headless API v2 over the runtime's injected fetch.
 *
 * - `Authorization: Bearer <apiKey>`. The key is never logged and never put in an error.
 * - V2 wraps results in `{ statusCode, messages, data }`. Some write endpoints answer HTTP 200 with a non-200
 *   `statusCode` in the body, so the body's `statusCode` wins when it reports an error.
 * - 429 (50 requests per minute per key) and 5xx are retryable; a network failure counts as a 5xx.
 */
import { ProviderError, errorCodeForStatus } from "emdash-niaga-commerce-contracts";
import type { ProviderRuntime } from "emdash-niaga-commerce-contracts";
import { baseUrlFor, type MayarSettings } from "./settings.js";

export const PROVIDER = "mayar";

export interface MayarEnvelope {
	statusCode?: number;
	messages?: unknown;
	message?: unknown;
	data?: unknown;
	hasMore?: boolean;
	nextStartingAfter?: string | null;
	[key: string]: unknown;
}

export interface MayarRequest {
	method?: "GET" | "POST";
	body?: unknown;
	query?: Record<string, string | number | undefined>;
}

/** Vendor text for an error, without anything that looks like the key, cut to a sane length. */
function vendorMessage(body: MayarEnvelope | null, apiKey: string): string {
	const raw = body?.messages ?? body?.message ?? "";
	const text = Array.isArray(raw) ? raw.map(String).join("; ") : typeof raw === "string" ? raw : JSON.stringify(raw);
	return (apiKey ? text.split(apiKey).join("[redacted]") : text).slice(0, 200);
}

export function apiKeyOf(rt: ProviderRuntime): string {
	const key = rt.credentials.apiKey;
	if (!key) throw new ProviderError(PROVIDER, "not_configured", "the apiKey credential is not set (MAYAR_API_KEY)");
	return key;
}

export async function mayarRequest(rt: ProviderRuntime, settings: MayarSettings, path: string, req: MayarRequest = {}): Promise<MayarEnvelope> {
	const apiKey = apiKeyOf(rt);
	const method = req.method ?? "GET";
	const url = new URL(baseUrlFor(settings) + path);
	for (const [k, v] of Object.entries(req.query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
	const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" };
	const init: RequestInit = { method, headers };
	if (req.body !== undefined) {
		headers["Content-Type"] = "application/json";
		init.body = JSON.stringify(req.body);
	}

	// Called detached: Workers' global fetch throws "Illegal invocation" when called as a method of another object,
	// and core may hand over the global fetch as `rt.fetch` (FaRaQueen hit this in production).
	const fetcher = rt.fetch;
	let res: Response;
	try {
		res = await fetcher(url.toString(), init);
	} catch (err) {
		rt.log.warn("mayar request failed before a response", { method, path });
		throw new ProviderError(PROVIDER, "upstream_unavailable", `network error on ${method} ${path}: ${String((err as Error)?.message ?? err).slice(0, 120)}`, {
			retryable: true,
		});
	}

	const text = await res.text();
	let body: MayarEnvelope | null = null;
	try {
		body = text ? (JSON.parse(text) as MayarEnvelope) : null;
	} catch {
		body = null;
	}
	const bodyStatus = typeof body?.statusCode === "number" ? body.statusCode : undefined;
	const status = !res.ok ? res.status : bodyStatus !== undefined && bodyStatus >= 400 ? bodyStatus : res.status;
	if (status >= 400) {
		const { code, retryable } = errorCodeForStatus(status);
		const details: Record<string, unknown> = {};
		const retryAfter = res.headers.get("retry-after");
		if (retryAfter) details.retryAfter = retryAfter;
		rt.log.warn("mayar request refused", { method, path, status });
		throw new ProviderError(PROVIDER, code, `${method} ${path} answered ${status}${body ? `: ${vendorMessage(body, apiKey)}` : ""}`, {
			status,
			retryable,
			details,
		});
	}
	if (!body) throw new ProviderError(PROVIDER, "upstream_unavailable", `${method} ${path} answered ${res.status} without JSON`, { status: res.status, retryable: true });
	return body;
}

/** `data` as an object, or a typed error when Mayar answered something else. */
export function dataObject(env: MayarEnvelope, what: string): Record<string, unknown> {
	const d = env.data;
	if (!d || typeof d !== "object" || Array.isArray(d)) throw new ProviderError(PROVIDER, "unknown", `${what}: response without a data object`, { retryable: true });
	return d as Record<string, unknown>;
}

/** Mayar times are epoch milliseconds (numbers); some older payloads use ISO strings. */
export function isoFrom(value: unknown): string | undefined {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) return new Date(value).toISOString();
	if (typeof value === "string" && value) {
		const n = Number(value);
		const d = Number.isFinite(n) && /^\d+$/.test(value) ? new Date(n) : new Date(value);
		return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
	}
	return undefined;
}
