import { describe, expect, it } from "vitest";
import { createFakeRuntime } from "emdash-niaga-commerce-contracts/testing";
import { createMayarProvider, estimateMayarFee, feeChannelFor, mayarFeeTable, mayarMethodFamily, parseMayarTransactions } from "../src/index.js";
import { API_KEY, SANDBOX, fakeMayar } from "./fake-mayar.js";
import { MAYAR_PAGE, V2_PAGE } from "./fixtures.js";

const mayar = createMayarProvider();

describe("actual fee mapping (ported from FaRaQueen superadmin-access.test.ts)", () => {
	it("parses the fee array of the transactions list into a total and its parts", () => {
		const fees = parseMayarTransactions(MAYAR_PAGE);
		expect(fees.find((f) => f.transactionId === "trx-a")).toEqual({
			transactionId: "trx-a",
			grossAmount: { amount: 23000, currency: "IDR" },
			total: { amount: 505, currency: "IDR" },
			parts: [
				{ kind: "platform", label: "mayar_fee", amount: { amount: 345, currency: "IDR" } },
				{ kind: "channel", label: "xendit_fee", amount: { amount: 160, currency: "IDR" } },
			],
			method: { family: "qris", channel: "QRIS" },
		});
		expect(fees.find((f) => f.transactionId === "trx-b")).toMatchObject({ total: { amount: 750 }, grossAmount: { amount: 50000 } });
		expect(fees.some((f) => f.transactionId === "trx-c")).toBe(false);
	});

	it("skips a paid row that is not settled yet (fee: []), instead of storing a zero fee", () => {
		const fees = parseMayarTransactions(V2_PAGE);
		expect(fees.map((f) => f.transactionId)).toEqual(["trx-member", "trx-invoice"]);
		expect(fees[1]).toEqual({
			transactionId: "trx-invoice",
			invoiceId: "inv-settled",
			grossAmount: { amount: 10000, currency: "IDR" },
			total: { amount: 219, currency: "IDR" },
			parts: [
				{ kind: "platform", label: "mayar_fee", amount: { amount: 150, currency: "IDR" } },
				{ kind: "channel", label: "xendit_fee", amount: { amount: 69, currency: "IDR" } },
			],
			method: { family: "qris", channel: "qris" },
			settledAt: "2026-12-01T21:00:00.000Z",
		});
	});

	it("emits one fee per distinct transaction id, sums repeated fee types, and labels unknown parts", () => {
		const fees = parseMayarTransactions({
			data: [
				{
					status: "settled", amount: 100000, transactionId: "t-1", paymentLinkTransactionId: "plt-1", paymentMethod: "VA_BCA",
					fee: [{ balanceHistoryType: "mayar_fee", debit: 1000 }, { balanceHistoryType: "mayar_fee", debit: 500 }, { balanceHistoryType: "xendit_fee", debit: 4000 }, { balanceHistoryType: "ppn_fee", debit: 440 }, { balanceHistoryType: "odd", debit: "x" }],
				},
			],
		});
		expect(fees.map((f) => f.transactionId)).toEqual(["t-1", "plt-1"]);
		expect(fees[0]?.parts.map((p) => [p.kind, p.label, p.amount.amount])).toEqual([
			["platform", "mayar_fee", 1500],
			["channel", "xendit_fee", 4000],
			["tax", "ppn_fee", 440],
		]);
		expect(fees[0]?.total.amount).toBe(5940);
		expect(fees[0]?.method).toEqual({ family: "virtual_account", channel: "VA_BCA" });
	});

	it("returns nothing for a body that is not a list", () => {
		expect(parseMayarTransactions(null)).toEqual([]);
		expect(parseMayarTransactions({ data: null })).toEqual([]);
	});
});

describe("listActualFees", () => {
	it("asks Mayar for the time range, 50 per page, and hands back the cursor", async () => {
		const api = fakeMayar();
		api.setTransactionsPage(V2_PAGE);
		const rt = api.runtime();
		const page = await mayar.listActualFees(rt, { from: "2026-12-01T00:00:00.000Z", to: "2026-12-02T00:00:00.000Z" });
		expect(page.fees.map((f) => f.transactionId)).toEqual(["trx-member", "trx-invoice"]);
		expect(page.cursor).toBe("1796155200000");
		const url = new URL(rt.calls[0]!.url);
		expect(`${url.origin}${url.pathname}`).toBe(`${SANDBOX}/transactions`);
		expect(Object.fromEntries(url.searchParams)).toEqual({ limit: "50", startAt: "2026-12-01T00:00:00.000Z", endAt: "2026-12-02T00:00:00.000Z" });
		expect(rt.calls[0]?.headers.authorization).toBe(`Bearer ${API_KEY}`);
		await mayar.listActualFees(rt, { from: "2026-12-01T00:00:00.000Z", to: "2026-12-02T00:00:00.000Z", cursor: page.cursor! });
		expect(new URL(rt.calls[1]!.url).searchParams.get("startingAfter")).toBe("1796155200000");
	});

	it("has no cursor on the last page", async () => {
		const api = fakeMayar();
		const page = await mayar.listActualFees(api.runtime(), { from: "2026-11-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" });
		expect(page.cursor).toBeUndefined();
		expect(page.fees).toHaveLength(2);
	});
});

describe("estimated fee table", () => {
	it("matches FaRaQueen's estimates on the Starter plan (fees.test.ts)", () => {
		expect(estimateMayarFee(84732, "qris").total).toBe(1864); // 2.2 % of 84732 = 1864.10
		expect(estimateMayarFee(84732, "virtual_account").total).toBe(1271 + 4000);
		expect(estimateMayarFee(0, "virtual_account").total).toBe(0);
	});

	it("lists one row per channel for each plan", () => {
		expect(mayarFeeTable("starter")).toEqual([
			{ channel: "qris", pct: 2.2, flat: 0 },
			{ channel: "virtual_account", pct: 1.5, flat: 4000 },
			{ channel: "ewallet", pct: 3, flat: 0 },
			{ channel: "ewallet_jenius", pct: 3.5, flat: 0 },
			{ channel: "card", pct: 4.1, flat: 2000 },
			{ channel: "retail_outlet", pct: 1.5, flat: 5000 },
			{ channel: "other", pct: 1.5, flat: 5000 },
		]);
		expect(mayarFeeTable("business").find((r) => r.channel === "qris")).toEqual({ channel: "qris", pct: 1.7, flat: 0 });
		expect(mayarFeeTable("enterprise").find((r) => r.channel === "card")).toEqual({ channel: "card", pct: 2.6, flat: 2000 });
	});

	it("comes close to what Mayar actually took (QRIS Rp10.000 on Starter: estimate 220, actual 219)", () => {
		const actual = parseMayarTransactions(V2_PAGE).find((f) => f.transactionId === "trx-invoice")!.total.amount;
		expect(actual).toBe(219);
		expect(estimateMayarFee(10000, "QRIS").total).toBe(220);
	});

	it("picks the row from a family or from Mayar's channel names", () => {
		expect(feeChannelFor("ewallet/jenius")).toBe("ewallet_jenius");
		expect(feeChannelFor("va/bni")).toBe("virtual_account");
		expect(feeChannelFor("bank_transfer")).toBe("virtual_account");
		expect(feeChannelFor("outlet/alfamart")).toBe("retail_outlet");
		expect(feeChannelFor("paylater")).toBe("other");
		expect(feeChannelFor(undefined)).toBe("other");
	});

	it("estimateFee labels its basis and follows the plan setting", () => {
		const rt = createFakeRuntime({ settings: { feePlan: "business" } });
		expect(mayar.estimateFee(rt, { amount: { amount: 100000, currency: "IDR" }, method: "qris" })).toEqual({
			total: { amount: 1700, currency: "IDR" },
			basis: { key: "mayar.fee.estimate", params: { plan: "business", channel: "qris", percent: 1.7, flat: 0 } },
		});
		expect(mayar.estimateFee(createFakeRuntime(), { amount: { amount: 100000, currency: "IDR" } }).total.amount).toBe(6500); // unknown method: 1.5 % + 5000
	});
});

describe("method families (ported from FaRaQueen fees.test.ts gatewayMethod)", () => {
	it("groups Mayar method names into the contract's families", () => {
		expect(["QRIS", "qris"].map(mayarMethodFamily)).toEqual(["qris", "qris"]);
		expect(["VA_BCA", "BNI", "virtual_account", "Bank Transfer", "va/mandiri", "VA_DANAMON"].map(mayarMethodFamily)).toEqual(Array(6).fill("virtual_account"));
		expect(["OVO", "DANA", "ShopeePay", "LINKAJA", "ewallet/gopay", "ewallet/jenius"].map(mayarMethodFamily)).toEqual(Array(6).fill("ewallet"));
		expect(["CREDIT_CARD", "card", "Kartu Kredit Debit"].map(mayarMethodFamily)).toEqual(["card", "card", "card"]);
		// FaRaQueen put these under "other"; the contract has families for them.
		expect(["ALFAMART", "outlet/alfamart", "Retail Alfamart"].map(mayarMethodFamily)).toEqual(Array(3).fill("retail_outlet"));
		expect(["akulaku", "Pay Later Akulaku"].map(mayarMethodFamily)).toEqual(["paylater", "paylater"]);
		expect([null, "", "Gratis"].map(mayarMethodFamily)).toEqual(["other", "other", "other"]);
	});
});
