# Niaga Payments: Mayar untuk EmDash Commerce

`emdash-niaga-payment-mayar` membuat toko [EmDash](https://github.com/emdash-cms/emdash) yang memakai
[Niaga commerce](https://github.com/baguskto/emdash-niaga-commerce) bisa menerima pembayaran lewat
[Mayar](https://mayar.id): QRIS, virtual account, e-wallet, kartu dan minimarket di halaman invoice Mayar.

Plugin ini mengimplementasikan kontrak `PaymentProvider` dari
[`emdash-niaga-commerce-contracts`](https://www.npmjs.com/package/emdash-niaga-commerce-contracts) dan bersifat
stateless: core commerce yang memegang pesanan, stok dan pembayaran, lalu memberi plugin ini `fetch`, kredensial dan
pengaturan di setiap panggilan. Kodenya diambil dari FaRaQueen, toko yang sudah jalan di akun Mayar yang dipakai
bersama tiga aplikasi lain.

**Status: 0.x, masih dikembangkan, belum siap produksi.** Baca "Apa yang didukung Mayar" sebelum dipakai sungguhan.

[English](README.md)

## Apa yang didukung Mayar

Dicek terhadap dokumentasi Mayar Headless API v2 dan dengan panggilan read-only ke akun produksi pada 2 Des 2026.

| Fitur | Mayar | Di plugin ini |
| --- | --- | --- |
| Invoice hosted (`POST /invoices/create`) dengan item, baris diskon (negatif), redirect URL, `extraData` | Ya | `createInvoice()` |
| Cek ulang status (`GET /invoices/{id}`, metode bayar dari `GET /transactions/{id}`) | Ya | `getPayment()` |
| Autentikasi webhook | Hanya callback token, tanpa tanda tangan body, tanpa timestamp | `verifyWebhook()` menjawab `trust: "token"`: core membaca ulang pembayaran sebelum mengubah apa pun |
| Biaya gateway aktual | Hanya di daftar transaksi, setelah settled (`mayar_fee` dan `xendit_fee`) | `listActualFees()` |
| Estimasi biaya sebelum biaya aktual diketahui | Tarif yang dipublikasikan | `estimateFee()` dan `mayarFeeTable()` |
| Menutup invoice yang belum dibayar | Ada di v2, belum diverifikasi live (lihat di bawah) | `cancelInvoice()` |
| **Refund lewat API** | **Tidak ada.** Mayar tidak punya endpoint refund | **Tidak didukung.** `capabilities.refunds` bernilai `"manual"` dan tidak ada `refund()`: refund dilakukan dari dashboard Mayar atau transfer bank, lalu dicatat di admin toko |
| Kedaluwarsa | **Tidak dihormati**: invoice tetap bisa dibayar setelah `expiredAt` | `capabilities.honoursExpiry` bernilai `false`, jadi core menerima pembayaran terlambat |
| Kunci idempotensi | Tidak ada | Core memanggil `createInvoice()` sekali per percobaan dan menyimpan id invoice |
| Mata uang | Hanya IDR | Mata uang lain ditolak sebelum memanggil Mayar |
| Batas laju | 50 request per menit per API key | 429 menjadi error yang bisa diulang, dengan `Retry-After` |

**Menutup invoice.** Panduan migrasi v2 menyebut invoice ditutup lewat aksi status produk
(`POST /hl/v2/products/{id}/close`, "invoice adalah payment link"); CLI resmi Mayar memanggil
`POST /hl/v2/invoices/{id}/close`. Plugin memanggil rute CLI dan pindah ke rute dokumentasi kalau mendapat 404.
Jawaban `200` dengan `messages: "failed"` dilaporkan sebagai konflik. Belum ada rute yang dipanggil live (satu-satunya
key yang tersedia adalah key produksi bersama dan hanya dipakai read-only), jadi uji dulu di sandbox Mayar.

**Host sandbox.** Sandbox Mayar sekarang `https://api.mayar.io/hl/v2` (key dari `web.mayar.io`). Host lama
`api.mayar.club` sudah tidak bisa di-resolve.

## Instalasi

```bash
pnpm add emdash-niaga-payment-mayar emdash-niaga-commerce-contracts
```

`emdash-niaga-commerce-contracts` adalah peer dependency yang dipakai bersama core commerce dan plugin Niaga lainnya.
Versi 0.1.1 mengimplementasikan contract `^0.3.0` (`emdash-niaga-commerce` 0.1.1); 0.1.0 untuk `^0.2.0` (core 0.1.0).
`emdash` adalah peer opsional: adapter-nya bisa jalan di mana saja, hanya entry `runtime` yang butuh EmDash 1.7 ke atas.

## Memasang di situs EmDash

`astro.config.mjs`:

```js
import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import { d1, r2 } from "@emdash-cms/cloudflare";
import { defineConfig } from "astro/config";
import emdash from "emdash/astro";
import { niagaPaymentMayar } from "emdash-niaga-payment-mayar";
// import { niagaCommerce } from "emdash-niaga-commerce"; // core, fase 2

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
          mode: "production",                     // "sandbox" (bawaan) memakai api.mayar.io
          descriptionMarker: "faraqueen-order:",  // hanya untuk akun Mayar bersama, lihat "Router webhook Mayar"
          fallbackEmailDomain: "pembeli.faraqueen.id",
        }),
        // niagaCommerce(),
      ],
    }),
  ],
});
```

Urutan plugin tidak berpengaruh: plugin ini mendaftarkan provider-nya ke registry commerce di `globalThis`, yang
dibaca oleh core.

Rahasia disimpan sebagai Worker secret (disarankan; jangan di-commit, jangan dicetak):

```bash
security find-generic-password -s <item-keychain-anda> -w | npx wrangler secret put MAYAR_API_KEY
security find-generic-password -s <item-keychain-anda> -w | npx wrangler secret put MAYAR_WEBHOOK_TOKEN
```

Untuk pengembangan lokal, isi nilai sandbox di `.dev.vars` (di-ignore git). Admin yang lebih suka formulir bisa mengisi
nilai yang sama di halaman pengaturan plugin, yang disimpan EmDash dalam bentuk terenkripsi; Worker secret selalu
menang atas formulir.

Lalu di dashboard Mayar (Integration, Webhook), isi URL webhook dengan rute webhook Mayar milik toko
(`https://<toko>/api/webhooks/mayar`, disediakan oleh core commerce) dan salin callback token ke `MAYAR_WEBHOOK_TOKEN`.

### Pengaturan

| Key | Jenis | Bawaan | Fungsi |
| --- | --- | --- | --- |
| `apiKey` | rahasia (`MAYAR_API_KEY`) | | API key Mayar dengan akses Read & Write |
| `webhookToken` | rahasia (`MAYAR_WEBHOOK_TOKEN`) | | Callback token dari pengaturan webhook Mayar; webhook tanpa token ini ditolak |
| `mode` | `sandbox` atau `production` | `sandbox` | Memilih `api.mayar.io` atau `api.mayar.id` |
| `descriptionMarker` | teks | kosong | Awalan setiap deskripsi invoice, diikuti kode pesanan |
| `feePlan` | `starter`, `business`, `enterprise` | `starter` | Biaya platform untuk estimasi (1,5 %, 1 %, 0 %) |
| `fallbackEmailDomain` | teks | `buyer.<host toko>` | Mayar wajib email; pembeli tanpa email mendapat `<nomor>@<domain>` |
| `apiBaseUrl` | URL | kosong | Mengganti base URL mode (proxy atau host uji) |

Pengaturan non-rahasia diambil dari formulir admin dulu, lalu dari opsi `niagaPaymentMayar()`, lalu nilai bawaan.

## Cara core memakainya

- `createInvoice()` membuat invoice; `getPayment()` adalah sumber kebenaran status dan nominal.
- Webhook: `verifyWebhook()` lalu `parseWebhook()`. `eventId` berbentuk `<event>:<data.id>` dan tetap sama saat Mayar
  mengirim ulang; core menambahkan id provider (`mayar:payment.received:<id>`) dan mencatat setiap event sekali, jadi
  replay tidak mengubah apa pun.
- Body webhook hanya petunjuk. `payment.received` yang diulang atau diubah tidak bisa membuat pesanan lunas, karena core
  membaca ulang invoice dan membandingkan nominalnya.
- Cron mengecek ulang invoice terbuka dengan `getPayment()` sebelum mengedaluwarsakan pesanan, dan memanggil
  `listActualFees()` tiap dua jam untuk mengganti estimasi dengan biaya aktual (dicocokkan lewat id transaksi dan
  nominal).
- Error berupa `ProviderError`: `unauthorized` (401/403), `invalid_request` (400), `not_found`, `conflict`,
  `rate_limited` dan `upstream_unavailable` (keduanya bisa diulang), `not_configured` kalau key belum ada. API key tidak
  pernah muncul di log atau pesan error.
- `resolveMayarRuntimeConfig({ env, settings })` menyusun kredensial dan pengaturan untuk `ProviderRuntime`, dengan
  Worker secret menang atas pengaturan yang tersimpan.

### Token webhook

Mayar tidak mendokumentasikan di mana callback token dikirim. Integrasi produksi di satu akun pernah melihatnya di
header `x-callback-token`, `x-mayar-token` atau `x-webhook-token`, sebagai `Authorization: Bearer <token>`, dan sebagai
`token` atau `callbackToken` di body JSON. Keenam tempat itu diterima, dibandingkan secara constant-time.

### Biaya

Estimasi memakai tarif yang dipublikasikan Mayar: biaya platform per paket (Starter 1,5 %, Business 1 %, Enterprise 0 %)
ditambah biaya channel, dihitung dari seluruh nominal dan dibulatkan per pesanan. Tabel Starter: QRIS 2,2 %, virtual
account 1,5 % + Rp4.000, e-wallet 3 %, Jenius 3,5 %, kartu 4,1 % + Rp2.000, minimarket 1,5 % + Rp5.000, lainnya 1,5 % +
Rp5.000.

Biaya aktual diambil dari `GET /hl/v2/transactions` dan dipetakan ke `ActualFee`: `mayar_fee` sebagai bagian platform,
`xendit_fee` sebagai bagian channel. Baris yang baru dibayar berstatus `paid` dengan `fee` kosong sampai settled; baris
seperti itu dilewati, jadi array kosong tidak pernah disimpan sebagai biaya nol. Contoh invoice QRIS Rp10.000 yang
sudah settled: `mayar_fee` 150 ditambah `xendit_fee` 69 sama dengan 219, estimasinya 220.

## Router webhook Mayar (akun Mayar bersama)

Mayar hanya mengizinkan **satu URL webhook per akun**. Kalau satu akun Mayar melayani beberapa aplikasi (FaRaQueen
berbagi akun dengan AuraCheck, KantorSaku dan Agent Market), pasang Worker router kecil di URL itu dan beri setiap
aplikasi sebuah marker:

1. Isi `descriptionMarker` di plugin ini, misalnya `faraqueen-order:`. Setiap deskripsi invoice lalu diawali
   `<marker><kodePesanan> `, misalnya `faraqueen-order:FQ-261130-Q349 Pesanan FQ-261130-Q349 di faraqueen.id`.
2. Mayar mengembalikan deskripsi invoice di `payment.received` sebagai `data.productDescription`. Router mengumpulkan
   semua string di payload (kedalaman berapa pun, field apa pun) dan meneruskan kiriman ke aplikasi yang marker-nya
   ditemukan. Jangan merutekan berdasarkan `merchantId`: nilainya sama untuk semua aplikasi di akun itu.
3. Teruskan request **apa adanya, byte demi byte, dengan semua header** (buang hanya header hop-by-hop seperti `host`
   dan `content-length`), karena token bisa ada di salah satu dari enam tempat di atas dan setiap aplikasi
   memverifikasinya sendiri.
4. Teruskan secara **sinkron** dan kembalikan status aplikasi ke Mayar, supaya 401 atau 5xx membuat Mayar mengirim ulang.
   Pakai service binding kalau aplikasinya Worker di akun yang sama.
5. Kiriman yang tidak cocok, termasuk event `testing` dari dashboard Mayar, dikirim ke aplikasi default.

Contoh kode router ada di [README.md](README.md#mayar-webhook-router-shared-mayar-accounts).

Di sisi aplikasi, plugin ini juga mengabaikan kiriman yang tidak membawa marker-nya (`type: "ignored"`), jadi kiriman
yang salah rute untuk aplikasi lain tidak pernah menyentuh pesanan. Di akun Mayar khusus, kosongkan marker dan arahkan
webhook Mayar langsung ke toko.

Uji marker baru di sandbox Mayar, jangan di akun produksi bersama: marker yang tidak dikenal akan jatuh ke aplikasi
default router.

## Pengembangan

```bash
pnpm install
pnpm typecheck
pnpm test        # tanpa jaringan: API Mayar tiruan dari respons yang direkam
pnpm build       # ESM dan .d.ts di dist/
```

Tes mencakup tes Mayar dari FaRaQueen (marker dan redirect invoice, fetch global di Workers, parsing biaya, keluarga
metode, estimasi), verifikasi webhook, replay dan token salah, pemetaan biaya, jalur close dan error, entry runtime
EmDash dengan `definePlugin` asli dari `emdash` 1.7, dan suite conformance dari
`emdash-niaga-commerce-contracts/conformance`. Tidak ada tes yang membuat invoice atau pembayaran di akun sungguhan.

Dicek manual pada 2 Des 2026: situs EmDash 1.7.0 (Astro 7, adapter Cloudflare) dengan `niagaPaymentMayar()` di
`astro.config.mjs` berhasil di-build, entry runtime ikut ter-bundle, dan situs jalan di workerd (`astro preview`).

Commit hanya dibuat oleh maintainer; hook `commit-msg` dan workflow `authorship` memastikannya.

## Lisensi

MIT
