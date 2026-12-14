# Security Policy

If you suspect a vulnerability, [report it privately](#reporting-a-vulnerability). For ordinary bugs, see [Contributing](./CONTRIBUTING.md).

## Supported Versions

Security fixes track the `main` branch and are deployed to the primary Oracle VPS runtime (`voution-api.service` + `voutio-media.service`, Node 22 + SQLite) and synced to the standby Cloudflare Workers + D1 deployment.

| Version / Branch | Supported |
|---|---|
| `main` (production) | Yes |
| Older commits | No |

## Architecture Security Guarantees

- **Credential Encryption at Rest & Hashed Tokens:** OAuth tokens, Telegram bot tokens, Discord webhook URLs, TOTP 2FA secrets, and admin OAuth client secrets stored in SQLite/D1 are encrypted with AES-256-GCM (`enc:v1:`) using `APP_ENCRYPTION_KEY` (minimum 32 characters; fail-closed on SQLite startup unless `REQUIRE_ENCRYPTION_KEY=false` is explicitly set for local development, which must never be enabled in production). Static API tokens, email verification tokens, password reset tokens, and team invitations are stored as SHA-256 hashes (`sha256:`), and passwords use versioned PBKDF2-SHA256 (`pbkdf2_sha256$100000$...`) with TOTP time-step replay protection.
- **6-Gate Human-in-the-Loop AI Publishing & Browser-Session Boundaries:** Remote MCP (`/mcp`) and static REST API tokens (`bm_live_...`, OAuth 2.1 `bmo_at_...` bound to `<origin>/mcp`) cannot self-approve or modify review tasks, schedule posts directly for autonomous publishing, manage team membership, configure external alert webhook/email destinations, or execute live external writes without human browser approval:
  1. Explicit opt-in MCP scope toggled from a signed-in browser session (`PUT /api/v2/settings/users/mcp-scopes` rejects API tokens).
  2. Brand write RBAC (`CLIENT_REVIEWER` collaborators are blocked).
  3. Matching `ReviewTask` in `APPROVED` status.
  4. Real browser session approval (`approvedVia: "human_session"`; API tokens receive `403 HUMAN_SESSION_REQUIRED`).
  5. Exact SHA-256 `contentRevision` hash match (including `networkOverrides`, attachments, and pinned destination account IDs).
  6. Single-use execution (`consumedAt` lock; replay returns `APPROVAL_ALREADY_CONSUMED`).
- **Fail-Closed Webhooks & SSRF Protection:** Inbound Stripe, Midtrans, and Meta webhooks verify cryptographic signatures over raw request bytes (`req.rawBody` required). Outbound alert webhooks and media downloads verify public HTTPS URLs with DNS IP checks blocking loopback, RFC1918, link-local, metadata, and self-origin hosts; Discord webhooks enforce official Discord hostnames (`discord.com`, `discordapp.com`, `canary.discord.com`, `ptb.discord.com`).
- **Stateless Signed Multipart Uploads:** VPS and R2 multipart video/PDF uploads bind `uploadId`, `blogId`, `userId`, `mimeType`, `totalBytes`, and expiry inside an HMAC-SHA256 `X-Upload-Token` header (never query strings), validate binary magic bytes on Part 1, and isolate optional upload signing keys via `MEDIA_UPLOAD_TOKEN_SECRET`.
- **No Secrets in Git:** Do not commit `.env`, API keys, OAuth client secrets, or live `bm_live_*` tokens.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Redact tokens, cookies, customer data and credentials from logs and screenshots. Include the affected commit or deployment, steps to reproduce with synthetic data, and the impact.

Choose either channel below.

1. Use GitHub **Private Vulnerability Reporting** under the **Security** tab of `wenn-id/voution` (if enabled), or
2. Email [support@voution.com](mailto:support@voution.com).

We aim to acknowledge reports within 48 hours and deploy fixes as quickly as verified.
