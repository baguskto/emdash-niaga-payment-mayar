# Niaga Payments: Mayar for EmDash Commerce

`emdash-niaga-payment-mayar` lets an [EmDash](https://github.com/emdash-cms/emdash) store built on
[Niaga commerce](https://github.com/baguskto/emdash-niaga-commerce) take payments through [Mayar](https://mayar.id):
QRIS, virtual accounts, e-wallets, cards and minimarkets on Mayar's hosted invoice page.

It implements the `PaymentProvider` contract from
[`emdash-niaga-commerce-contracts`](https://www.npmjs.com/package/emdash-niaga-commerce-contracts) and is a stateless
adapter: the commerce core owns orders, stock and payments, and hands this plugin a `fetch`, credentials and settings
on every call. The code was ported from FaRaQueen, a live store on a Mayar account shared with three other apps.

**Status: 0.x, in development, not ready for production.** Read "What Mayar supports" before going live.

[Bahasa Indonesia](README.id.md)

## What Mayar supports

Checked against the Mayar Headless API v2 docs and with read-only calls on a production account on 2 Dec 2026.

| Feature | Mayar | In this plugin |
| --- | --- | --- |
| Hosted invoice (`POST /invoices/create`) with line items, discount lines, redirect URL, `extraData` | Yes | `createInvoice()` |
| Status re-check (`GET /invoices/{id}`, payment method from `GET /transactions/{id}`) | Yes | `getPayment()` |
| Webhook authentication | A callback token only, no body signature, no timestamp | `verifyWebhook()` answers `trust: "token"`: core re-reads the payment before changing anything |
| Actual gateway fee | Only in the transaction list, once settled (`mayar_fee` plus `xendit_fee`) | `listActualFees()` |
| Fee estimate before the actual fee is known | Published rates | `estimateFee()` and `mayarFeeTable()` |
| Close an unpaid invoice | Yes in v2, not yet verified live (see below) | `cancelInvoice()` |
| **Refund through the API** | **No.** Mayar has no refund endpoint | **Not supported.** `capabilities.refunds` is `"manual"` and there is no `refund()`: refund from the Mayar dashboard or by bank transfer, and record it in the store admin |
| Expiry | **Not honoured**: an invoice stays payable after `expiredAt` | `capabilities.honoursExpiry` is `false`, so core accepts late payments |
| Idempotency key | No | Core calls `createInvoice()` once per attempt and keeps the invoice id |
| Currency | IDR only | Other currencies are refused before any call |
| Rate limit | 50 requests per minute per API key | 429 is a retryable error with `Retry-After` |

**Closing invoices.** The v2 migration guide says invoices close through the product status action
(`POST /hl/v2/products/{id}/close`, "invoices are payment links"); Mayar's own CLI calls
`POST /hl/v2/invoices/{id}/close`. The plugin calls the CLI's route and falls back to the docs' route on a 404. A
`200` answer with `messages: "failed"` is reported as a conflict. Neither route has been called live yet (the only key
available is a shared production key, used read-only), so verify it on the Mayar sandbox before relying on it.

**Sandbox host.** Mayar's sandbox is now `https://api.mayar.io/hl/v2` (keys from `web.mayar.io`). The older
`api.mayar.club` no longer resolves.

## Install

```bash
pnpm add emdash-niaga-payment-mayar emdash-niaga-commerce-contracts
```

`emdash-niaga-commerce-contracts` is a peer dependency, shared with the commerce core and the other Niaga plugins.
Version 0.1.1 implements contract `^0.3.0` (`emdash-niaga-commerce` 0.1.1); 0.1.0 implements `^0.2.0` (core 0.1.0).
`emdash` is an optional peer: the adapter itself runs anywhere, only the `runtime` entry needs EmDash 1.7 or later.

## Wire it into an EmDash site

`astro.config.mjs`:

```js
import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import { d1, r2 } from "@emdash-cms/cloudflare";
import { defineConfig } from "astro/config";
import emdash from "emdash/astro";
import { niagaPaymentMayar } from "emdash-niaga-payment-mayar";
// import { niagaCommerce } from "emdash-niaga-commerce"; // the core, phase 2

export default defineConfig({
  output: "server",
  adapter: cloudflare(),
  integrations: [
    react(),
    emdash({
      database: d1({ binding: "DB", session: "auto" }),
      storage: r2({ binding: "MEDIA" }),
      plugins: [
        niagaPaymentMayar({
          mode: "production",                     // "sandbox" (default) uses api.mayar.io
          descriptionMarker: "faraqueen-order:",  // only on a shared Mayar account, see "Mayar webhook router"
          fallbackEmailDomain: "pembeli.faraqueen.id",
        }),
        // niagaCommerce(),
      ],
    }),
  ],
});
```

Plugin order does not matter: the plugin registers its provider into the commerce registry on `globalThis`, which
the core reads.

Secrets, as Worker secrets (preferred; never commit them, never print them):

```bash
security find-generic-password -s <your-keychain-item> -w | npx wrangler secret put MAYAR_API_KEY
security find-generic-password -s <your-keychain-item> -w | npx wrangler secret put MAYAR_WEBHOOK_TOKEN
```

For local development put sandbox values in `.dev.vars` (git-ignored). Admins who prefer a form can instead fill the
same values in the plugin's settings page, where EmDash stores them encrypted; a Worker secret wins over the form.

Then, in the Mayar dashboard (Integration, Webhook), set the webhook URL to the store's Mayar webhook route
(`https://<store>/api/webhooks/mayar`, injected by the commerce core) and copy the callback token into
`MAYAR_WEBHOOK_TOKEN`.

### Settings

| Key | Kind | Default | What it does |
| --- | --- | --- | --- |
| `apiKey` | secret (`MAYAR_API_KEY`) | | Mayar API key with Read & Write access |
| `webhookToken` | secret (`MAYAR_WEBHOOK_TOKEN`) | | Callback token from Mayar's webhook settings; webhooks without it are refused |
| `mode` | `sandbox` or `production` | `sandbox` | Picks `api.mayar.io` or `api.mayar.id` |
| `descriptionMarker` | text | empty | Prefix of every invoice description, followed by the order code |
| `feePlan` | `starter`, `business`, `enterprise` | `starter` | Platform fee used in estimates (1.5 %, 1 %, 0 %) |
| `fallbackEmailDomain` | text | `buyer.<store host>` | Mayar needs an email; buyers without one get `<phone>@<domain>` |
| `apiBaseUrl` | URL | empty | Replaces the mode's base URL (a proxy or test host) |

Non-secret settings come from the admin form first, then from the `niagaPaymentMayar()` options, then the defaults.

## How core uses it

```ts
import { getPaymentProvider } from "emdash-niaga-commerce-contracts";
import { resolveMayarRuntimeConfig } from "emdash-niaga-payment-mayar";

const mayar = getPaymentProvider("mayar")!;
const { credentials, settings } = resolveMayarRuntimeConfig({ env, settings: storedPluginSettings });
const rt = { fetch, log, credentials, settings, locale, now: () => new Date() };

const invoice = await mayar.createInvoice(rt, { orderCode, idempotencyKey, amount, lines, customer, description, expiresAt, returnUrl, locale });
// webhook route: verify, record once by eventId, then re-read
const verdict = await mayar.verifyWebhook(rt, raw);          // { ok: true, trust: "token" }
const event = mayar.parseWebhook(rt, raw);                   // { type: "payment.updated", eventId, invoiceId, orderCode, statusHint }
const payment = await mayar.getPayment(rt, invoice.invoiceId); // authoritative: compare payment.amount with the order total
```

- `eventId` is `<event>:<data.id>` and stays the same when Mayar retries a delivery; core prefixes the provider id
  (`mayar:payment.received:<id>`) and records each event once, so a replay changes nothing.
- The body is only a hint. A replayed or edited `payment.received` cannot mark an order paid, because core re-reads
  the invoice and compares the amount.
- The cron re-checks open invoices with `getPayment()` before expiring them, and calls `listActualFees()` every two
  hours to replace estimates with actual fees (matched on transaction id and amount).
- Errors are `ProviderError`s: `unauthorized` (401/403), `invalid_request` (400), `not_found`, `conflict`,
  `rate_limited` and `upstream_unavailable` (both retryable), `not_configured` when the key is missing. The API key
  never appears in a log line or an error.

### Webhook token

Mayar does not document where the callback token travels. Production integrations on one account have seen it in the
`x-callback-token`, `x-mayar-token` or `x-webhook-token` header, as `Authorization: Bearer <token>`, and as `token`
or `callbackToken` in the JSON body. All six places are accepted, compared in constant time. The plugin declares those
headers in `webhookHeaders` so the core's route passes them through.

### Fees

Estimates use Mayar's published rates: a platform fee by plan (Starter 1.5 %, Business 1 %, Enterprise 0 %) plus the
channel fee, applied to the whole amount and rounded half up per order. Starter table:

| Channel | Estimate |
| --- | --- |
| QRIS | 2.2 % |
| Virtual account | 1.5 % + Rp4.000 |
| E-wallet (DANA, OVO, LinkAja, ShopeePay) | 3 % |
| Jenius | 3.5 % |
| Card | 4.1 % + Rp2.000 (Mayar quotes the card fee before tax) |
| Minimarket | 1.5 % + Rp5.000 (Mayar quotes Rp5.000 to Rp7.500) |
| Other | 1.5 % + Rp5.000 |

Actual fees come from `GET /hl/v2/transactions` and are mapped to `ActualFee` with `mayar_fee` as the platform part
and `xendit_fee` as the channel part. A freshly paid row has `status: "paid"` and an empty `fee` array until it
settles; such rows are skipped, so an empty array is never stored as a zero fee. Example from a live settled QRIS
invoice of Rp10.000: `mayar_fee` 150 plus `xendit_fee` 69 is 219, against an estimate of 220.

## Mayar webhook router (shared Mayar accounts)

Mayar allows **one webhook URL per account**. If one Mayar account serves several apps (FaRaQueen shares one with
AuraCheck, KantorSaku and Agent Market), put a small router Worker on that URL and give every app a marker:

1. Set `descriptionMarker` in this plugin, for example `faraqueen-order:`. Every invoice description then starts with
   `<marker><orderCode> `, for example `faraqueen-order:FQ-261130-Q349 Pesanan FQ-261130-Q349 di faraqueen.id`.
2. Mayar echoes the invoice description in `payment.received` as `data.productDescription`. The router collects every
   string in the payload (any depth, any field) and forwards the delivery to the app whose marker one of them contains.
   Do not route on `merchantId`: it is the same for every app on the account.
3. Forward the request **byte for byte with all headers** (drop only hop-by-hop headers such as `host` and
   `content-length`), because the token may travel in any of the six places above and each app verifies it itself.
4. Forward **synchronously** and return the app's own status to Mayar, so a 401 or a 5xx makes Mayar retry. Use a
   service binding when the app is a Worker on the same account.
5. Send unmatched deliveries, including Mayar's dashboard `testing` event, to a default app.

```ts
// Sketch of the router (Cloudflare Worker). Each env.APP_* is a service binding.
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const raw = await req.text();
    const strings = new Set<string>();
    const walk = (v: unknown, d = 0): void => {
      if (d > 20 || v == null) return;
      if (typeof v === "string") strings.add(v);
      else if (typeof v === "object") for (const x of Object.values(v)) walk(x, d + 1);
    };
    try { walk(JSON.parse(raw)); } catch { /* not JSON: default leg */ }
    const has = (marker: string) => [...strings].some((s) => s.includes(marker));
    const target = has("faraqueen-order:") ? env.APP_FARAQUEEN : env.APP_DEFAULT;
    const headers = new Headers(req.headers);
    for (const h of ["host", "content-length", "connection", "transfer-encoding"]) headers.delete(h);
    return target.fetch(new Request(req.url, { method: "POST", headers, body: raw }));
  },
};
```

On the app side this plugin also ignores deliveries that do not carry its marker (`type: "ignored"`), so a misrouted
delivery for another app never touches an order. On a dedicated Mayar account leave the marker empty and point the
Mayar webhook straight at the store.

Test new markers on the Mayar sandbox, never on the shared production account: an unknown marker falls through to the
router's default app.

## The Niaga family

| Plugin | What it does |
|---|---|
| [emdash-niaga-commerce](https://github.com/baguskto/emdash-niaga-commerce) | The store: products, variants, stock, cart, checkout, orders, vouchers, admin |
| [emdash-niaga-payment-mayar](https://github.com/baguskto/emdash-niaga-payment-mayar) | Payments: QRIS, virtual accounts and e-wallets through Mayar |
| [emdash-niaga-shipping-biteship](https://github.com/baguskto/emdash-niaga-shipping-biteship) | Shipping: live courier rates, booking, labels and tracking through Biteship |
| [emdash-niaga-autoprint](https://github.com/baguskto/emdash-niaga-autoprint) | Auto-print labels, invoices and packing slips on a thermal printer |

Each one can be swapped for another provider that implements the same contract. This plugin is also a worked example
of the adapter pattern for other gateways (Xendit, Midtrans, Stripe): implement `PaymentProvider`, keep it stateless,
and pass `describePaymentProviderConformance()`.

## Development

```bash
pnpm install
pnpm typecheck
pnpm test        # no network: a fake Mayar API built from recorded responses
pnpm build       # ESM and .d.ts in dist/
```

Tests: the ported FaRaQueen Mayar tests (invoice marker and redirect, global fetch in Workers, fee parsing, method
families, estimates), webhook verification, replays and bad tokens, fee mapping, the close and error paths, the
EmDash runtime entry against the real `emdash` 1.7 `definePlugin`, and the contract conformance suite from
`emdash-niaga-commerce-contracts/conformance`. Fixtures are shaped from FaRaQueen's stored Mayar payloads, the shared
webhook router's fixtures and read-only calls; no test creates an invoice or a payment on a real account.

Checked by hand on 2 Dec 2026: an EmDash 1.7.0 site (Astro 7, Cloudflare adapter) with `niagaPaymentMayar()` in
`astro.config.mjs` builds, bundles the runtime entry, and boots under workerd (`astro preview`) serving pages and
plugin routes.

Commits are authored by the maintainer only; a `commit-msg` hook and the `authorship` workflow enforce it.

## Licence

MIT
