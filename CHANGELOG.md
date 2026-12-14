# Changelog

All notable changes shipped to **Voution** are documented here.
A public web view is also served at `https://voution.com/changelog`.

## Unreleased

- Adopt the MIT License for Voution and welcome external pull requests under the same license.
- Document local setup, the MCP draft workflow and private security reporting.

## 2026-12-12 - Security Audit Remediation, CI Guards & Low/Info Hardening
- **Security & Auth Hardening:** Enforced human browser-session approval for API-token scheduled publishing, team management, review task decisions, and external alert destinations; hashed stored API/verification/invitation tokens (`sha256:`); added versioned PBKDF2-SHA256 markers with 10-128 character password policy, dummy-hash timing equalization, TOTP time-step replay protection, 48h verification token expiry, `POST /api/v2/auth/logout-all`, production loopback CORS/Origin blocking, and Meta deauthorize/data-deletion `signed_request` callbacks.
- **MCP & Webhook Hardening:** Bound MCP OAuth 2.1 access tokens to `<origin>/mcp`, labeled third-party MCP tool outputs as untrusted data, validated approval assignees against the active brand roster, added input length caps and generic MCP internal error responses, required raw request bodies on Meta and Stripe webhooks, and added refund/chargeback/dispute downgrade handling in billing.
- **Database, Scheduler & Media Daemon:** Added migration `0013_hardening_indexes.sql` and aligned `D1PlatformRepository` bootstrap indexes with migrations; added CAS `updateGlobalMeta()`, `claimToken`-scoped payment fulfillment locks, `0600`/`0700` file permissions, SQLite `undefined` parameter rejection, scheduler max-lateness protection (`MAX_SCHEDULE_LATENESS_HOURS`), header-only media upload tokens, gated `/health` telemetry, pre-rename transcode probing, queue caps, duration-scaled ffmpeg timeouts, and systemd hardening directives.
- **Frontend, Supply Chain & Docs:** Self-hosted Inter, Plus Jakarta Sans, and Roboto Mono fonts via `@fontsource/*` (tightening CSP to remove external font origins); added `apiRequest` timeouts, centralized 401 handling, safe `next`/`oauthError` validation, lazy-loaded `LandingView`, keyboard support on Planner collage tiles, deterministic DNS stubs in tests, `.github/dependabot.yml`, and synchronized `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, and `docs/VPS_RELEASE.md`.

## 2026-12-10 - Turnstile Bot Protection, Social Sign-In & Planner UX Refresh
- Integrated Cloudflare Turnstile widget and server-side verification across registration, sign-in, password reset, and invite acceptance.
- Added Google, GitHub, and Facebook social sign-in with PKCE/state cookies and 2FA challenge support.
- Upgraded Planner multi-file carousel uploads, Feeds/Stories/Reels placement selector with live previews, automatic thumbnail extraction, and Voution motion boot splash.

## 2026-12-09 - Primary Domain Launch at `voution.com`
- Bound `voution.com` and `www.voution.com` custom domains with automatic `301` canonical redirects from `www.voution.com` to `https://voution.com` (preserving path and query string).
- Updated `index.html`, `public/robots.txt`, `public/sitemap.xml`, fallback origins, `plugins/voution/`, and GitHub repository homepage to `https://voution.com`.
- Added `media.voution.com` Let's Encrypt TLS virtual host on Oracle VPS Caddy, switched `MEDIA_SERVER_URL` to `https://media.voution.com`, enabled `https://voution.com` + `https://www.voution.com` CORS, and verified Resend `EMAIL_FROM` at `no-reply@voution.com`.

## 2026-12-09 - Phase 4: Voution Identity + OAuth 2.1 PKCE Remote MCP & Dynamic Client Registration
- **Brand & Repo Update (`ef15775`):** Renamed brand from Voutio to **Voution** (`voution.app`, repo `wenn-id/voution` with `301` redirect from `wenn-id/voutio`; internal VPS daemon `voutio-media` preserved for zero downtime).
- **MCP OAuth 2.1 + PKCE (`S256`) Server (`server/services/mcpOAuth.ts`, zero D1 migration):**
  - Added RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp`) and RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration`).
  - Updated `401` on `POST /mcp` to emit `WWW-Authenticate: Bearer realm="voution-mcp", resource_metadata="..."` and updated `GET /mcp` discovery JSON (MCP tool count remains `18`).
  - Added RFC 7591 Dynamic Client Registration (`POST /oauth/register`) with self-authenticating HMAC-signed `client_id` (zero D1 table bloat) and strict `redirect_uri` allowlisting (public HTTPS without IP literals/fragments, loopback `localhost`/`127.0.0.1`/`[::1]`, approved desktop MCP schemes).
  - Added `GET /oauth/authorize` -> Vue SPA consent view (`/oauth/consent`, [OAuthConsentView.vue](src/views/OAuthConsentView.vue)) requiring signed-in human browser session (`403 HUMAN_SESSION_REQUIRED` for API tokens), mandatory PKCE `S256` (`plain` rejected), granular MCP scope selection, and optional **per-brand restriction** for role-scoped team MCP.
  - Added `POST /oauth/token` (`authorization_code` + rotating `refresh_token`, accepts both `application/x-www-form-urlencoded` and JSON in Cloudflare Workers and Fastify) with atomic CAS single-use auth-code replay revocation and rotated refresh-token reuse detection.
  - Added RFC 7009 `POST /oauth/revoke`, plus `GET /api/v2/mcp/oauth/grants` and `DELETE /api/v2/mcp/oauth/grants/:id` inside Settings -> API, MCP & 2FA.
  - Preserved all **6-gate human approval invariants**: OAuth 2.1 access tokens (`bmo_at_*`) always resolve to `authMethod: 'api_token'` and effective scopes are the intersection of grant scopes and account-level MCP scopes.

## 2026-12-08 - Phase 3: Automation Flows v2, Knowledge AI Reply Agent & VPS ffmpeg Pipeline
- **Self-Hosted Oracle VPS Media Server (`services/voutio-media`, `media.voution.com`):**
  - Added `ffmpeg`/`ffprobe` serial FIFO worker (`MAX_FFMPEG_JOBS = 1`, `-threads 2`, `Nice=10`, `MemoryMax=1536M`) to auto-transcode incompatible videos (`.webm`, `.mov`, non-H.264/yuv420p/AAC, width > 1920) to social-ready H.264 + AAC `+faststart` MP4.
  - Added JPEG poster thumbnail extraction (`<= 720px` wide) served publicly at `GET/HEAD /m/:id/thumb.jpg` and `/thumb/:id.jpg`.
  - Added Worker API routes `GET /api/v2/media/:id/meta` and `POST /api/v2/media/:id/process` plus thumbnail/status badges & manual optimize button in `PlannerView.vue`.
  - Added chunked 8 MiB disk-streaming YouTube Data API v3 resumable uploader (`POST /internal/youtube/upload`) with strict `googleapis.com` redirect allowlist; `socialPublish.ts` automatically delegates VPS-hosted YouTube/Shorts uploads up to **1 GB** with zero Worker RAM buffering.
- **Automation Flows v2 (`server/services/flowEngine.ts`):**
  - Expanded signed webhook ingestion (`POST /api/v2/webhooks/:network`) to handle `comment`, `dm_keyword`, `story_reply`, and `story_mention` triggers plus `channelSubtype: 'messenger'` for Facebook Page DMs.
  - Added mandatory-follow gate (`requireFollow` + `followPromptText`), natural human delay presets (`instant` 0s / `casual` 15-45s / `human` 1-3m / `relaxed` 5-10m) backed by existing D1 outbox `nextRetryAt` (zero migration), spam keyword auto-hide (`spam_guard` / `autoHideSpam` via Meta Graph API suppressing DM queueing), optional public reply rotation, and Facebook comment auto-like (TikTok public API v2 honestly logged as `unsupported`).
  - Added `PATCH /api/v2/flows/:id`, `DELETE /api/v2/flows/:id`, and 4 Phase 3 flow templates.
- **Unified Inbox, FB Messenger & Knowledge-Backed AI Reply Agent (`server/services/knowledgeReplyAgent.ts`):**
  - Added `subtype=messenger` and `handoff=NEEDS_HUMAN` filters in `GET /api/v2/inbox/threads` and `InboxView.vue` alongside FB Messenger, Threads, X, and Bluesky channel selectors.
  - Added brand Knowledge Base CRUD (`GET/POST /api/v2/inbox/knowledge`, `PATCH/DELETE /api/v2/inbox/knowledge/:id`, plain-text + uncompressed PDF `Tj` extractor with honest compressed-PDF note) and per-brand AI settings (`PUT /api/v2/inbox/ai-config`).
  - Added `POST /api/v2/inbox/threads/:id/draft-ai` (`Draft AI` button with grounded citations, confidence badge, Workers AI / Gemini / OpenAI / deterministic fallback, never auto-sends), `PATCH /api/v2/inbox/threads/:id/handoff` (`BOT_READY` / `NEEDS_HUMAN` / `HUMAN_ACTIVE`), and manual comment moderation (`POST /hide-comment`, `POST /like-comment`).

## 2026-12-08 - Phase 2: 11-Platform Publishing Parity, R2 Multipart & Pro Planner
- **Repository setup:** Added `LICENSE`, `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, and `.github/` templates on `wenn-id/voution`.
- **Publishing expanded from 6 to 11 live destinations:**
  - Added **TikTok** Content Posting API v2 (direct video post, Creator Inbox draft export, and multi-photo carousel up to 35 images).
  - Added **YouTube / Shorts** Data API v3 resumable video upload with `#Shorts` helper and privacy controls.
  - Added **Pinterest** API v5 pin creation (single image and multi-image pin carousel with board ID, title, and destination link).
  - Added **Telegram** Bot API connection verifier & publisher (`sendMessage`, `sendPhoto`, `sendVideo`, `sendDocument`, `sendMediaGroup`).
  - Added **Discord** Webhook connection verifier (strict Discord host allowlist) & publisher with optional rich embed support.
  - Upgraded **Instagram** with Reels video (`REELS`), **Stories** (`STORIES`), collaborator handles (up to 3), and optional first comment.
  - Upgraded **Facebook Page** with single/multi-photo, video, and optional first comment publishing.
  - Upgraded **Threads** with image/video media and **multi-part threads (up to 11 chained posts)** with configurable delay.
  - Upgraded **LinkedIn** with **PDF document carousel** upload flow (`Documents API` -> `rest/posts`).
- **Cloudflare R2 Multipart Media & Range Streaming:**
  - Added chunked multipart upload endpoints (`GET /api/v2/media/capabilities`, `POST /api/v2/media/multipart/init`, `PUT /api/v2/media/multipart/:uploadId/part/:partNumber`, `POST /api/v2/media/multipart/:uploadId/complete`, `DELETE /api/v2/media/multipart/:uploadId`) gated safely on `env.MEDIA_BUCKET` with HMAC-SHA256 `uploadToken` integrity and Part 1 magic-byte verification (supports videos up to 1 GB, `.mov`, and `.pdf` documents).
  - Added HTTP `Range` (`206 Partial Content`) serving on `GET /api/v2/media/:id`.
- **Pro Planner Workflow:**
  - Added per-network overrides (`networkOverrides`) folded into SHA-256 `contentRevision` approval hashing.
  - Added side-by-side multi-platform live preview inside the Planner composer.
  - Added `Idempotency-Key` header deduplication on `POST /api/v2/planner/posts`.
  - Added RFC 4180 **CSV Bulk Import** (`POST /api/v2/planner/bulk-import`) with `dryRun` preview & validation (up to 100 rows).
  - Added **Idea Board** (`BACKLOG`, `WRITING`, `READY`, `SCHEDULED`) with 1-click promote to Planner draft.

## 2026-12-08 - Phase 1: Voution Launch, Pricing, Public Docs & Plugin (`23732da`)
- Shipped Voution UI, metadata, SEO canonicals, transactional emails, PDF/CSV exports, OpenAPI 3.1, and Remote MCP (`server.name: "voution"`).
- Updated pricing tiers with USD/IDR dual currency toggle: Free (\$0 / Rp0, 14-day Growth trial), Creator (\$5 / Rp49k), Growth (\$19 / Rp199k), Agency (\$59 / Rp649k).
- Added public `/docs` (`DocsView.vue`) and `/changelog` (`ChangelogView.vue`) routes and updated `sitemap.xml`.
- Added installable plugin bundle at `plugins/voution/`.
- Added `docs/VOUTION_DOMAIN_CUTOVER.md` for future `voution.app` cutover and billing secrets setup.

## 2026-12-08 - Earlier Production Hardening
- **`e1bdb80`:** Fixed Resend `422` sender validation via `parseSenderAddress()` guard and updated live `EMAIL_FROM` secret.
- **`8c8343a`:** Added Instagram 90-day `rebackfill=1`, isolated ephemeral Stories from `POST_INVENTORY_TABLE_CAP`, preserved legacy D1 insights, and added Stories archive banner.
- **`94fcffe`:** Fixed stale-request loading spinner hotfix in `InboxView`, `PlannerView`, `ReportingView`, and `TasksView`.
- **`281895a`:** Shipped Remote MCP Server (`/mcp`, 18 tools, 3 prompts), OpenAPI 3.1 (`/api/v2/openapi.json`), 6-gate SHA-256 human-in-the-loop approval, editable MCP scopes, and 50-row agent audit log.
