/**
 * Recorded Mayar shapes. Ids, amounts and customer data are replaced; the structure is what Mayar returned:
 * - FaRaQueen's stored payloads (payments.raw, mayar-webhook-router fixtures, superadmin-access.test.ts MAYAR_PAGE);
 * - read-only GETs on the shared production account on 2 Dec 2026 (invoice detail, transaction detail, transaction
 *   list, payment channels), structure only;
 * - docs.mayar.id v2 examples where no live sample exists (create invoice, close).
 */

/** POST /hl/v2/invoices/create, docs example and FaRaQueen's production response shape. */
export const CREATE_RESPONSE = (id: string, transactionId: string) => ({
	statusCode: 200,
	messages: "success",
	data: { id, transactionId, link: `https://baguskto.myr.id/invoices/${id.slice(0, 10)}`, expiredAt: 1796184000000, extraData: { orderCode: "NG-261202-TEST", noCustomer: "NG-261202-TEST" } },
});

/** GET /hl/v2/invoices/{id}: the live v2 keys. Transactions carry only id and extraData. */
export const INVOICE_DETAIL = (over: Record<string, unknown> = {}) => ({
	statusCode: 200,
	messages: "success",
	data: {
		id: "6675fae7-0000-4ba1-89cc-000000000001",
		amount: 48366,
		status: "unpaid",
		userId: "281b45e7-0000-0000-0000-000000000000",
		link: "ibzfrf4880",
		expiredAt: 1796184000000, // 2026-12-02T04:00:00Z, one hour after the test clock
		transactions: [{ id: "trx-0000-0001", extraData: { orderCode: "NG-261202-TEST", noCustomer: "NG-261202-TEST" } }],
		customerId: "cus-0000",
		customer: { id: "cus-0000", email: "siti@example.com", mobile: "6281234567890", name: "Siti Aminah" },
		transactionId: "trx-0000-0001",
		paymentUrl: "https://baguskto.myr.id/invoices/ibzfrf4880",
		paymentLinkId: "6675fae7-0000-4ba1-89cc-000000000001",
		...over,
	},
});

/** GET /hl/v2/transactions/{id}: the live v2 keys (an unpaid one says status "created", paymentMethod null). */
export const TRANSACTION_DETAIL = (over: Record<string, unknown> = {}) => ({
	statusCode: 200,
	messages: "success",
	data: {
		id: "trx-0000-0001",
		extraData: { orderCode: "NG-261202-TEST" },
		amount: 48366,
		createdAt: 1796176800000, // 2026-12-02T02:00:00Z
		updatedAt: 1796177400000, // 2026-12-02T02:10:00Z
		status: "paid",
		expirationDate: 1796184000000,
		invoiceCode: "INV-202612-XXXX",
		isCrossSell: false,
		orderVariant: null,
		paymentMethod: "QRIS",
		paymentLink: { id: "6675fae7-0000-4ba1-89cc-000000000001", amount: 48366, status: "active", expiredAt: null, link: "ibzfrf4880", type: "invoice" },
		customer: { id: "cus-0000", email: "siti@example.com", name: "Siti Aminah", mobile: "6281234567890" },
		user: { id: "281b45e7", name: "Merchant" },
		...over,
	},
});

/** FaRaQueen superadmin-access.test.ts MAYAR_PAGE: the shape GET /transactions returned on 30 Nov 2026. */
export const MAYAR_PAGE = {
	statusCode: 200,
	messages: "success",
	hasMore: false,
	data: [
		{
			id: "bal-1", credit: 23000, status: "settled", balanceHistoryType: "payment_request", paymentMethod: "QRIS", amount: 23000, transactionId: "trx-a", paymentLinkTransactionId: "trx-a",
			fee: [{ id: "f1", balanceHistoryType: "mayar_fee", debit: 345 }, { id: "f2", balanceHistoryType: "xendit_fee", debit: 160 }],
		},
		{ id: "bal-2", credit: 50000, status: "settled", paymentMethod: "QRIS", amount: 50000, transactionId: "trx-b", fee: [{ balanceHistoryType: "mayar_fee", debit: 750 }] },
		{ id: "bal-3", credit: 10000, status: "pending", paymentMethod: "QRIS", amount: 10000, transactionId: "trx-c" },
	],
};

/**
 * The live v2 list on 2 Dec 2026, structure kept: a freshly paid invoice row with `fee: []` (not settled yet), and
 * settled rows with mayar_fee and xendit_fee. Amounts and fee debits are the real ones.
 */
export const V2_PAGE = {
	statusCode: 200,
	messages: "success",
	total: 4,
	hasMore: true,
	nextStartingAfter: "1796155200000",
	data: [
		{ id: "bal-10", transactionId: "trx-paid", paymentLinkTransactionId: "trx-paid", credit: 22000, amount: 22000, status: "paid", balanceHistoryType: "invoice", paymentMethod: "QRIS", createdAt: 1796173200000, paymentLinkId: "inv-paid", fee: [] },
		{
			id: "bal-11", transactionId: "trx-member", paymentLinkTransactionId: "trx-member", credit: 10000, amount: 10000, status: "settled", balanceHistoryType: "membership_payment", paymentMethod: "QRIS", createdAt: 1796162400000, paymentLinkId: "pl-member",
			fee: [{ id: "f10", balanceHistoryType: "mayar_fee", debit: 400 }, { id: "f11", balanceHistoryType: "xendit_fee", debit: 69 }],
		},
		{
			id: "bal-12", transactionId: "trx-invoice", paymentLinkTransactionId: "trx-invoice", credit: 10000, amount: 10000, status: "settled", balanceHistoryType: "invoice", paymentMethod: "qris", createdAt: 1796158800000, paymentLinkId: "inv-settled",
			fee: [{ id: "f12", balanceHistoryType: "mayar_fee", debit: 150 }, { id: "f13", balanceHistoryType: "xendit_fee", debit: 69 }],
		},
		{ id: "bal-13", transactionId: "trx-free", credit: 0, amount: 0, status: "settled", balanceHistoryType: "saas", paymentMethod: "Gratis", createdAt: 1796155200000, fee: [] },
	],
};

const MARKER = "faraqueen-order:";

/**
 * payment.received for an invoice on the shared account (mayar-webhook-router FARAQUEEN_PAYLOAD): Mayar echoes the
 * invoice description as data.productDescription and carries the invoice id in data.productId.
 */
export const PAYMENT_RECEIVED = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
	event: "payment.received",
	data: {
		id: "fake-fq-txn-0000",
		transactionId: "fake-fq-txn-0000",
		status: "SUCCESS",
		transactionStatus: "paid",
		merchantId: "fake-merchant",
		customerId: "fake-fq-customer",
		amount: 48366,
		productId: "6675fae7-0000-4ba1-89cc-000000000001",
		productName: "Invoice",
		productDescription: `${MARKER}NG-261202-TEST Pesanan NG-261202-TEST di faraqueen.id`,
		productType: "invoice",
		...over,
	},
	...extra,
});

/** A KantorSaku payment on the same account (router KANTORSAKU_PAYLOAD): no FaRaQueen marker. */
export const KANTORSAKU_PAYMENT = {
	event: "payment.received",
	data: {
		id: "fake-ks-txn-0000",
		transactionId: "fake-ks-txn-0000",
		status: "SUCCESS",
		merchantId: "fake-merchant",
		amount: 10000,
		productId: "fake-ks-payment-link-0000",
		productName: "Penagihan",
		productDescription: "Kantor Saku Uji 15 menit (testos.bagusin.site)",
		productType: "payment_request",
	},
};

/** Mayar's dashboard "test webhook" payload (router fixture). */
export const TESTING_PAYLOAD = {
	event: "testing",
	data: { id: "123456789", status: "SUCCESS", merchantId: "12345", productId: "11223344", productName: "Product Example", productType: "digital_product" },
};

export const PAYMENT_REMINDER = {
	event: "payment.reminder",
	data: { id: "fake-fq-reminder-0000", productId: "6675fae7-0000-4ba1-89cc-000000000001", productDescription: `${MARKER}NG-261202-TEST Pesanan NG-261202-TEST di faraqueen.id` },
};
