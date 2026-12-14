<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./public/brand/voution-letter-wave-loop-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./public/brand/voution-letter-wave-loop.svg" />
    <img alt="Voution" src="./public/brand/voution-letter-wave-loop.svg" width="560" />
  </picture>
</p>

# Voution

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**Open-source social media management for people and AI agents.**

Plan posts, publish to 11 platforms and compare results across accounts. AI agents can use MCP or OpenAPI to analyze performance and prepare drafts. A person reviews the exact revision before it can go live.

[Run locally](#local-development--verification) · [Connect an AI agent](#try-the-mcp-connector) · [Contribute](./CONTRIBUTING.md) · [Report a vulnerability](./SECURITY.md#reporting-a-vulnerability)

- **Live Production App:** [voution.com](https://voution.com)
- **Public API & MCP Docs:** [voution.com/docs](https://voution.com/docs)
- **Public Changelog:** [voution.com/changelog](https://voution.com/changelog)
- **Remote MCP Endpoint:** `https://voution.com/mcp`
- **OpenAPI 3.1 Schema:** `https://voution.com/api/v2/openapi.json`

---

## Key Capabilities

### 1. Multi-Platform Publishing (11 Live Destinations)
- **Instagram:** Single image, 2-10 image carousel, **Reels video**, **Stories (`STORIES`)**, collaborator handles (up to 3), and optional first comment.
- **Facebook Page:** Text feed, single/multi-photo, video, and optional first comment.
- **Threads:** Text, single image, video, and **multi-part threads (up to 11 chained posts)** with configurable delay.
- **TikTok:** Content Posting API v2 direct video post, **Creator Inbox draft export**, and multi-photo carousel (up to 35 photos).
- **YouTube / Shorts:** Data API v3 resumable video upload with `#Shorts` tag toggle and privacy status (`public` / `unlisted` / `private`).
- **LinkedIn:** Text posts and **PDF document carousel** upload (`Documents API` -> `rest/posts`).
- **Pinterest:** API v5 single-image and multi-image pins with `board_id`, title, description, and destination link.
- **Telegram:** Verified Bot API publishing (`sendMessage`, `sendPhoto`, `sendVideo`, `sendDocument`, `sendMediaGroup`).
- **Discord:** SSRF-safe official Discord Webhook publishing with optional rich embeds.
- **X (Twitter) & Bluesky:** Direct live text posting with character-limit validation.

### 2. Pro Planner & Self-Hosted VPS / R2 Media Pipeline
- **1 GB Multipart Media & Range Streaming:** Chunked binary uploads (`PUT /api/v2/media/multipart/:uploadId/part/:partNumber`, up to 1 GB videos, `.mov`, `.webm`, and `.pdf` documents) bound to HMAC-SHA256 stateless `uploadToken`s, Part 1 magic-byte checks, and HTTP `Range` (`206 Partial Content`) streaming. Supports Cloudflare R2 (`MEDIA_BUCKET`) or the live self-hosted Oracle VPS media origin (`services/voutio-media`, 97 GiB block volume, Caddy TLS), with clean D1 fallback for assets `<= 1 MB`.
- **`ffmpeg` Auto-Transcode, Thumbnails & YouTube > 64 MB Uploader:** The Oracle VPS media daemon auto-transcodes incompatible videos into H.264 + AAC `+faststart` MP4 via a serial FIFO queue, serves JPEG poster thumbnails at `/m/:id/thumb.jpg`, and streams YouTube/Shorts resumable uploads in 8 MiB chunks straight from disk (up to 1 GB, zero Worker RAM buffering).
- **Per-Network Overrides:** Tailor caption, first comment, placement, privacy, title, board ID, collaborators, or thread parts per platform. Every override is hashed into the SHA-256 `contentRevision` approval lock.
- **Side-by-Side Live Preview:** Compare how each selected network renders your post in real time inside the composer.
- **CSV Bulk Import:** RFC 4180 parser (`POST /api/v2/planner/bulk-import`) with `dryRun` validation preview (up to 100 rows per batch).
- **Idea Board:** 4-stage Kanban (`BACKLOG`, `WRITING`, `READY`, `SCHEDULED`) with 1-click promote to Planner draft.
- **`Idempotency-Key` Deduplication:** Safe retries on `POST /api/v2/planner/posts` without duplicate posts or double quota charges.

### 3. Automation Flows v2, Unified Inbox & Knowledge AI Reply Agent
- **Flows v2:** Signed webhook automation for IG Comment-to-DM, keyword DMs (`dm_keyword`), IG Story replies & mentions, mandatory-follow gates, natural delay presets (`instant` / `15-45s` / `1-3m` / `5-10m` via durable D1 outbox), spam keyword auto-hide (`spam_guard`), optional public reply rotation, and Facebook comment auto-like.
- **Unified Inbox + FB Messenger:** Filter conversations by channel (incl. dedicated Facebook Messenger filter), status, and human-handoff state, with manual Hide spam / Like comment moderation controls.
- **Knowledge-Backed AI Reply Agent:** Per-brand FAQ / catalog / policy / uncompressed PDF knowledge base powering the `Draft AI` button with grounded citations, confidence badge, and `BOT_READY` / `NEEDS_HUMAN` / `HUMAN_ACTIVE` handoff (operators always review and send manually).

### 4. Verified Analytics & Command Center
- Cross-channel KPI aggregation, 90-day Instagram `rebackfill=1`, ephemeral Instagram Stories archiving, organic vs paid separation, Content Pillar & Cross-Channel Mirror comparison, monthly goal pacing, proactive viral/drop alerts, 3D real-time web telemetry (`/tracker.js`), and binary PDF 1.4 / RFC 4180 CSV exports.
- Daily metrics record which fields the connector measured. An explicit zero counts. Missing fields stay blank in CSV and unavailable in the API. Legacy provider zeros without measurement evidence are treated as unknown.
- Brand summaries expose separate `deliveryTotals` for impressions, views and website pageviews. The legacy `impressions` KPI ID and chart slot use the headline `deliveryUnit`. Read `series[].deliveries` for the native daily counts. CSV uses the native header and appends other measured units. MCP returns separate named totals.
- Changes compare the same account on matching day offsets. Deep-dive comparisons show the paired values, coverage and full observed sums separately. A zero baseline or no shared days yields no percentage.

#### Campaign spend and ROAS

TikTok Ads and Google Ads refresh 30 days at a time and retain up to 90 days of confirmed coverage. A refresh replaces the overlapping dates only after all requests succeed and campaign delivery reconciles to the account. A failed refresh keeps the previous campaign rows visible as stale and excludes them from current totals and new reports. Older imports need one successful refresh to establish coverage. Check `totals.available`, `totals.warnings` and each campaign’s `metricsStatus` before displaying results.

Missing payment values leave revenue and ROAS unavailable. Only spend with reported purchase value contributes to ROAS. Google Ads keeps all conversion value in `conversionValue` and counts only purchase actions with variable values and known attribution windows toward revenue. Lead values and fixed estimates are excluded. Totals with incompatible purchase definitions, currencies or windows have no blended ROAS.

### 5. Universal AI Agent Connector (Remote MCP + OAuth 2.1 PKCE + OpenAPI 3.1)
- Works with **Antigravity**, **Cursor**, **Claude (1-click OAuth 2.1 Remote Connector & Code/Desktop)**, **ChatGPT (Custom MCP & GPT Actions)**, **n8n**, and any JSON-RPC 2.0 MCP client.
- **OAuth 2.1 + PKCE (`S256`) + Dynamic Client Registration:** Full RFC 9728 (`/.well-known/oauth-protected-resource`), RFC 8414 (`/.well-known/oauth-authorization-server`), RFC 7591 (`POST /oauth/register`), browser consent UI (`/oauth/consent`) with granular scope + **per-brand** access restriction, rotating 30-day refresh tokens with reuse detection, and RFC 7009 (`POST /oauth/revoke`) alongside static Bearer tokens (`VOUTION_API_TOKEN`).
- Installable local plugin bundle at [`plugins/voution/`](./plugins/voution/README.md) (zero committed secrets; uses `${VOUTION_API_TOKEN}`).
- **18 tools** + **3 prompts** (`weekly-umkm-review`, `mirror-audit`, `draft-week-content`).
- **6-Gate Human-in-the-Loop Approval:** Neither static API tokens nor OAuth 2.1 access tokens (`authMethod: 'api_token'`) can self-approve review tasks, schedule posts directly without human approval, manage workspace team membership, configure external alert destinations, or execute live external writes without a signed-in browser human approval matching the exact SHA-256 revision hash (single-use `consumedAt` lock).

---

## Try the MCP connector

Connect a compatible MCP client to `https://voution.com/mcp` using the [connector guide](./plugins/voution/README.md). Authorize a test brand with read access for analytics. Start with a read-only request.

> Summarize the last seven days for my test brand. Separate paid and organic results, flag missing metrics and suggest three ideas for next week.

With draft permissions, try a second request.

> Turn the first idea into an Instagram caption and a LinkedIn post. Save both as drafts. Do not schedule or publish them.

Review the drafts in Voution. Editing a post changes the revision and requires a new approval before publishing.

## Hosted plans at Voution.com

The prices below apply to the managed service. The [MIT License](./LICENSE) covers the repository code. Running your own instance requires your own infrastructure and provider credentials.

| Internal Plan Key | Display Tier | USD / mo (Stripe) | IDR / mo (Midtrans) | Brand Limit | Monthly Posts |
|---|---|---|---|---|---|
| `FREE` | **Free** *(14-day Growth trial)* | `$0` | `Rp0` | `1` | `20` |
| `STARTER` | **Creator** | `$5` | `Rp49,000` | `2` | Unlimited |
| `ADVANCED` | **Growth** | `$19` | `Rp199,000` | `8` | Unlimited |
| `ENTERPRISE_CUSTOM` | **Agency** | `$59` | `Rp649,000` | `30` | Unlimited |

---

## Production Stack

- **Frontend (`src/`):** Vue 3 + TypeScript + Vite (lazy-loaded chunks, self-hosted fonts) + Pinia + Vue Router + Three.js (`--bm-*` light/dark semantic token system).
- **Primary Runtime (`server/index.ts`, `voution-api.service`):** Fastify on Node 22 + persistent SQLite (`SQLITE_DB_PATH`) with AES-256-GCM (`enc:v1:`) credential encryption and embedded scheduler.
- **Standby Edge Worker (`worker/index.ts`, `server/cloudflare/edgeRouter.ts`):** Cloudflare Workers + Static Assets + D1 SQLite (`migrations/0001_production_schema.sql` through `migrations/0013_hardening_indexes.sql`), with `workers_dev = false` and cron disabled unless `ENABLE_WORKER_CRON=true`.
- **Media (`MEDIA_SERVER_URL` or `MEDIA_BUCKET`):** Live self-hosted Oracle VPS media origin (`services/voutio-media`, 97 GiB ext4 block volume, Caddy Let's Encrypt TLS, `ffmpeg` auto-transcode, thumbnails, 8 MiB chunked YouTube streaming uploader) or optional Cloudflare R2 multipart.
- **Scheduler:** The primary VPS runs the scheduler in `voution-api.service`. Worker cron triggers stay disabled while the VPS handles production traffic.
- **AI:** Cloudflare Workers AI (`env.AI`), Gemini (`x-goog-api-key`), or OpenAI-compatible gateway.

---

## Local Development & Verification

Use Node.js 22 (latest patch) and npm. In a fresh checkout, start the API and web app together.

```sh
git clone https://github.com/wenn-id/voution.git
cd voution
npm ci
npm run dev
```

Open [the local web app](http://127.0.0.1:5173). Vite proxies `/api/` to Fastify on port 4000. Without `SQLITE_DB_PATH`, local development uses plaintext file storage. Use synthetic data and keep live credentials out of this setup.

Run these checks from a second terminal in the repository root.

```bash
npm run build        # vue-tsc + VPS server tsc + Vite production SPA build
npm test             # Full backend Vitest suite (SQLite/D1, OAuth, billing, MCP, publishing, media)
npm run test:ui      # Frontend jsdom UI test suite with coverage threshold
```

## Self-hosting

For a persistent Node deployment, set `SQLITE_DB_PATH` to a writable database path outside your checkout and supply a stable, private `APP_ENCRYPTION_KEY` via the service environment. Back up the database and key separately. Configure provider credentials and callbacks for your own domain. Run only one scheduler against the same workspace data.

The runbooks below describe Voution’s infrastructure. Substitute your own domains, service names and provider resources before deploying.

### Release to production

The primary deployment uses Node and SQLite on the VPS. Follow the [VPS release and rollback runbook](./docs/VPS_RELEASE.md) and verify the public revision and a completed scheduler tick.

### Deploy the standby Cloudflare Worker

```bash
npx wrangler login
npx wrangler secret put APP_ENCRYPTION_KEY   # Required (min 32 chars)
npm run cf:deploy
```

- Deployment & R2 setup details: [CLOUDFLARE_DEPLOY.md](./CLOUDFLARE_DEPLOY.md)
- Custom domain (`voution.com`) & Stripe/Midtrans secrets cutover: [docs/VOUTION_DOMAIN_CUTOVER.md](./docs/VOUTION_DOMAIN_CUTOVER.md)
- 5-Phase product roadmap spec: [docs/superpowers/specs/2026-12-08-voutio-rebrand-and-roadmap-design.md](./docs/superpowers/specs/2026-12-08-voutio-rebrand-and-roadmap-design.md)
- Security policy & vulnerability disclosure: [SECURITY.md](./SECURITY.md)
- Release history: [CHANGELOG.md](./CHANGELOG.md)

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the development workflow, testing and pull request guidelines. Please [report vulnerabilities privately](./SECURITY.md#reporting-a-vulnerability).

## License

Copyright (c) 2026 Voution (wenn-id). Released under the [MIT License](./LICENSE).
