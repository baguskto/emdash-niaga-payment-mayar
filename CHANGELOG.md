# Changelog

All notable changes to `emdash-niaga-payment-mayar`.

## 0.1.1 (2 Dec 2026)

### Changed

- Implements contract `^0.3.0` (`MAYAR_CONTRACT_RANGE`), for `emdash-niaga-commerce` 0.1.1 and
  `emdash-niaga-commerce-contracts` 0.3.0. Under the 0.x rule a 0.3.0 registry refuses a provider declaring `^0.2.0`.
  No change to the adapter: contracts 0.3.0 adds print-side fields only.

## 0.1.0 (2 Dec 2026)

Implements `PaymentProvider` from `emdash-niaga-commerce-contracts` (contract `^0.1.0`) on Mayar Headless API v2.

### Added

- `createInvoice` with the description marker for shared Mayar accounts, the redirect URL, discount lines,
  `extraData` (order code, idempotency key) and a placeholder email for buyers without one.
- `getPayment`: invoice status re-check, with the payment method and time read from the paid transaction.
- Token webhook verification (six token places, constant time) and parsing to stable event ids; deliveries without
  the marker are ignored on a shared account.
- `listActualFees`: the transaction list mapped to actual fees (`mayar_fee` as platform, `xendit_fee` as channel),
  skipping rows that are not settled yet.
- `estimateFee` and `mayarFeeTable`: the estimate table per channel and plan.
- `cancelInvoice`: closes an unpaid invoice (`/invoices/{id}/close`, falling back to `/products/{id}/close`).
- No `refund()`: Mayar has no refund API, so `capabilities.refunds` is `"manual"`.
- EmDash plugin: `niagaPaymentMayar()` descriptor, `runtime` entry that registers the provider, and the settings
  schema (API key and webhook token as secrets, mode, marker, fee plan, fallback email domain, base URL override).
