## Deployment prerequisites

Before merging, configure the GitHub production environment with required
reviewers and restrict deployment to main. Without reviewer protection the
release job fails closed. Pull requests run verification only.

Before the first tracked migration, back up D1 and compare the remote schema
with the committed SQL files. Wrangler records applied files in d1_migrations.
Review any previously applied but untracked migrations before approving the
first run. Keep applied files immutable and add new changes in numbered files.

# Panduan deploy Worker cadangan Voution

Produksi utama menggunakan VPS Oracle dan SQLite, dengan `voution-api.service` sebagai proses API dan scheduler. Ikuti [runbook rilis VPS](./docs/VPS_RELEASE.md) untuk rilis produksi utama. Konfigurasi Worker cadangan menyimpan `routes = []` dan `crons = []` selama VPS aktif.

## 1. Deploy Worker cadangan

Buka terminal di folder proyek ini, lalu jalankan:

```bash
npx wrangler login
npm run cf:deploy -- --confirm-remote
```

Apa yang dilakukan `npm run cf:deploy -- --confirm-remote` secara otomatis:
1. Memastikan sesi login Cloudflare Wrangler aktif.
2. Membuat database **Cloudflare D1** bernama `beeloft-metric-db` dan menuliskan `database_id` ke `wrangler.toml`.
3. Menjalankan migrasi D1 yang belum tercatat dengan Wrangler.
4. Membuat bucket **Cloudflare R2** `beeloft-metric-media` (jika R2 sudah diaktifkan di akun Cloudflare Anda via Dashboard -> R2 -> Enable R2; lalu uncomment `[[r2_buckets]]` di `wrangler.toml` untuk mengaktifkan upload multipart video hingga 1 GB & PDF carousel. Jika belum, upload media `<= 1 MB` / `<= 1.4 MB` base64 tetap berjalan otomatis memakai tabel D1 agar aman di bawah batas baris 2 MB D1).
5. Mem-build bundle produksi frontend ke `dist/` dan men-deploy Worker dengan pengaturan rute dan Cron di `wrangler.toml`.

> **Catatan Provisioning Admin Awal & Free Trial 14 Hari**: Pendaftaran publik di `https://voution.com/register` **selalu** membuat akun standar (`USER`, belum terverifikasi email) dengan **Free Trial 14 hari** pada paket Growth (`ADVANCED`, hingga 8 brand, unlimited jadwal post, dan ekspor laporan), lalu otomatis beralih ke paket `FREE` (1 brand, 20 post/bulan) saat masa 14 hari berakhir jika belum upgrade berbayar. Untuk mempromosikan akun admin pertama pada deployment baru secara aman: (1) daftar akun operator lalu verifikasi emailnya lewat `/activate-user`, (2) set secret sementara minimal 24 karakter `npx wrangler secret put ADMIN_BOOTSTRAP_TOKEN`, (3) panggil `POST https://voution.com/api/v2/auth/bootstrap-admin` dengan header `X-Bootstrap-Token` dan body `{"email":"admin@domain.com"}`, lalu (4) hapus secret sementara dengan `npx wrangler secret delete ADMIN_BOOTSTRAP_TOKEN`.

---

## 2. Secret Wajib Produksi (`APP_ENCRYPTION_KEY`)

Sebelum menyimpan token OAuth sosial, TOTP 2FA secret, atau OAuth app client secret di D1 produksi, **wajib** mengatur `APP_ENCRYPTION_KEY` (minimal 32 karakter acak, simpan backup aman di password manager). Penulisan secret ke D1 produksi akan menolak (fail closed) jika secret ini belum terpasang.

```bash
npx wrangler secret put APP_ENCRYPTION_KEY
```

Untuk rotasi kunci tanpa downtime (zero-downtime dual-key rotation) ke format `enc:v1:` (AES-256-GCM):
1. Set `APP_ENCRYPTION_KEY_PREVIOUS` ke kunci lama (bisa beberapa kunci dipisahkan koma) lalu perbarui `APP_ENCRYPTION_KEY` ke kunci baru:
   ```bash
   npx wrangler secret put APP_ENCRYPTION_KEY_PREVIOUS
   npx wrangler secret put APP_ENCRYPTION_KEY
   ```
2. Selama `APP_ENCRYPTION_KEY_PREVIOUS` aktif, semua pembacaan tetap bisa mendekripsi baris yang masih memakai kunci lama maupun yang sudah memakai kunci baru, sedangkan penulisan baru otomatis memakai kunci baru.
3. Jalankan `reencryptStoredCredentials(newKey)` secara resumable (bertahap / idempoten) hingga seluruh baris `oauth_credentials`, `users.totp_secret`, dan `platform_meta` terenkripsi dengan kunci baru.
4. Setelah rotasi selesai 100%, hapus `APP_ENCRYPTION_KEY_PREVIOUS` via `npx wrangler secret delete APP_ENCRYPTION_KEY_PREVIOUS`.

---

## 3. Konfigurasi Secret Opsional (OAuth Sosial, Email, Payment Gateway & AI)

Fitur inti (Multi-user Auth, 2FA TOTP, Real-Time Website Tracker `tracker.js`, Public SmartLinks `/bio/:slug`, Planner Calendar, R2 Media Upload, Inbox, Studio Reports, dan Workers AI) langsung berjalan tanpa secret tambahan.

Untuk mengaktifkan integrasi pihak ketiga, tambahkan secret melalui `npx wrangler secret put <NAMA_SECRET>` atau lewat **Cloudflare Dashboard -> Workers & Pages -> beeloft-metric -> Settings -> Variables and Secrets**:

### Email Transaksional (Verifikasi Email, Reset Password, Invite Tim)
Pilih salah satu provider:
- `RESEND_API_KEY`: API key dari Resend (`https://resend.com`)
- `MAILCHANNELS_API_KEY`: API key MailChannels
- `SMTP_RELAY_URL`: Endpoint HTTP relay milik Anda
- `EMAIL_FROM`: Alamat pengirim (default: `noreply@voution.com`)

### Payment Gateway (Upgrade Paket Otomatis)
- **Midtrans Snap (IDR)**:
  - `MIDTRANS_SERVER_KEY`: Server Key Midtrans Anda
  - `MIDTRANS_CLIENT_KEY`: Client Key Midtrans Anda
  - `MIDTRANS_IS_PRODUCTION`: `"true"` untuk live atau `"false"` untuk sandbox
  - Set Payment Notification URL di dashboard Midtrans ke: `https://voution.com/api/v2/webhooks/billing/midtrans`
- **Stripe Checkout (USD)**:
  - `STRIPE_SECRET_KEY`: Secret key Stripe (`sk_live_...`)
  - `STRIPE_WEBHOOK_SECRET`: Signing secret webhook Stripe (`whsec_...`) ke `https://voution.com/api/v2/webhooks/billing/stripe`
  - **Event Stripe yang wajib diaktifkan** (untuk endpoint baru maupun yang sudah aktif):
    - `checkout.session.completed` (pembayaran instan kartu/dompet)
    - `checkout.session.async_payment_succeeded` (aktivasi paket untuk pembayaran tertunda seperti SEPA, ACH, atau transfer bank)
    - `checkout.session.async_payment_failed` (menandai order gagal dan melepas kupon jika pembayaran tertunda ditolak)
    - `checkout.session.expired` (menandai sesi checkout kedaluwarsa dan melepas kupon yang ditahan)
    - `charge.refunded` (menyesuaikan atau menjeda benefit paket jika pembayaran di-refund)
    - `charge.dispute.created` (menyesuaikan atau menjeda benefit paket jika terjadi dispute/chargeback)

### OAuth2 Sosial Media & Auto-Publish API
Setel Redirect URI di portal developer masing-masing platform ke `https://voution.com/api/v2/oauth/<network>/callback`:
- **Instagram / Facebook / Meta Ads / Threads**: `META_APP_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN` (Webhook URL: `https://voution.com/api/v2/webhooks/instagram`)
- **TikTok**: `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`
- **YouTube / Google Business / Google Ads**: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- **X (Twitter)**: `X_CLIENT_ID`, `X_CLIENT_SECRET`
- **LinkedIn**: `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`

### AI Eksternal (Opsional jika ingin selain Cloudflare Workers AI bawaan)
- `GEMINI_API_KEY` atau `OPENAI_API_KEY`

---

## 3. Auto-Deploy dari GitHub Actions (CI/CD)
Workflow `.github/workflows/deploy-cloudflare.yml` sudah disiapkan. Tambahkan repository secrets berikut di GitHub (`wenn-id/voution` -> Settings -> Secrets and variables -> Actions):
- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

Pull request ke `main` menjalankan tes dan build. Push ke `main` juga dapat memperbarui Worker cadangan jika kredensial Cloudflare tersedia. Verifikasi rilis VPS secara terpisah melalui runbook.
