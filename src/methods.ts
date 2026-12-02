/**
 * Mayar reports the payment method as free text ("QRIS", "qris", "VA_BCA", "Bank Transfer Mandiri", "OVO",
 * "ewallet/dana"). Fees and reports work per family. Ported from FaRaQueen's `gatewayMethod`, with the contract's
 * richer families: minimarkets are `retail_outlet` and Akulaku-style lenders are `paylater` (FaRaQueen had them under
 * "other").
 */
import type { PaymentMethodFamily } from "emdash-niaga-commerce-contracts";

export function mayarMethodFamily(method: string | null | undefined): PaymentMethodFamily {
	const m = String(method ?? "").toLowerCase();
	if (!m) return "other";
	if (m.includes("qris") || m === "qr") return "qris";
	// Banks before e-wallets, so "VA_DANAMON" is not read as DANA.
	if (/(^|[^a-z])va([^a-z]|$)|virtual|bank|transfer|bca|bni|bri|mandiri|permata|cimb|bsi|bjb|danamon|sahabat/.test(m)) return "virtual_account";
	if (/ovo|dana|shopee|linkaja|gopay|wallet|jenius|astrapay/.test(m)) return "ewallet";
	if (/card|credit|kartu|visa|master|jcb|amex/.test(m)) return "card";
	if (/alfamart|alfamidi|indomaret|indomart|outlet|retail/.test(m)) return "retail_outlet";
	if (/akulaku|kredivo|paylater|atome|indodana/.test(m)) return "paylater";
	return "other";
}
