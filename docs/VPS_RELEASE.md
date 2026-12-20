# Primary VPS release and rollback

`voution-api.service` serves the primary app and runs scheduled work against SQLite. The media daemon has a separate service. The GitHub Actions workflow checks the build and can update the standby Cloudflare Worker.

## Release

1. On the host, inspect the unit with `systemctl cat voution-api.service`. Identify its working directory, environment file, service account, and persistent SQLite path. Record the current revision and retain its application files and built SPA for rollback.
2. Preflight `APP_ENCRYPTION_KEY` in the service environment file before restarting. Startup with `SQLITE_DB_PATH` requires `APP_ENCRYPTION_KEY` to be at least 32 characters (fail-closed unless `REQUIRE_ENCRYPTION_KEY=false` is explicitly set for local dev). If the existing key is shorter than 32 characters, generate a new random primary key (>= 32 characters) for `APP_ENCRYPTION_KEY` and place the previous non-empty key in `APP_ENCRYPTION_KEY_PREVIOUS` so existing encrypted OAuth and TOTP ciphertext remains readable while rotating. Keep `APP_ENCRYPTION_KEY_PREVIOUS` in place until the key retirement procedure below has passed.
3. Prepare a separate checkout of the intended Git commit. Use the Node 22 version supported by CI, then run `npm ci`, `npm test`, and `npm run build`. Before updating the service, take a consistent SQLite backup using SQLite’s backup API or the shell’s `.backup` command. Keep it with the existing credential-key backup.
4. Point the existing service at the validated checkout using the host’s release convention. Preserve its persistent storage path, validated encryption key configuration, and other service settings. Set `APP_REVISION` in the service environment to the checkout’s full `git rev-parse HEAD`. Set both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` when using Turnstile. Define the trusted proxy chain explicitly for the host: set `TRUSTED_PROXY_IPS` to the comma-separated reverse-proxy peer IPv4/IPv6 addresses (loopback `127.0.0.1` and `::1` are trusted by default; list any non-loopback proxy or tunnel peer explicitly) and set `TRUST_CF_CONNECTING_IP=true` only when Cloudflare proxies directly to this origin (leave it unset or `false` if traffic arrives without Cloudflare). Without these settings behind a shared reverse proxy or Cloudflare edge, all visitors resolve to the proxy IP and share a single 3-per-hour registration rate-limit bucket.
5. If you changed the unit definition, run `sudo systemctl daemon-reload`. Restart the application with `sudo systemctl restart voution-api.service`.
6. Compare the `revision` in `curl -fsS https://voution.com/api/v2/system/readiness` with the intended commit. Confirm `systemctl is-active voution-api.service` reports `active`. Check `sudo journalctl -u voution-api.service --since '5 minutes ago' --no-pager` for a `cron tick completed` entry after the restart. The first tick starts about 15 seconds after the application starts. Exercise sign-in, a read-only workspace page, and verify trusted-proxy client IP isolation (confirm two visitors from distinct networks do not share one registration rate-limit bucket, e.g. by checking separate client buckets behind the configured proxy) before declaring the release healthy.

## Retiring the previous encryption key

Do this only after the release is healthy and the service is running with the new `APP_ENCRYPTION_KEY`, so every new write already uses it.

1. Take a consistent SQLite backup as in Release step 3 and keep the old key with it.
2. From the release checkout, as the service account and with the service environment loaded (`SQLITE_DB_PATH`, `APP_ENCRYPTION_KEY`, `APP_ENCRYPTION_KEY_PREVIOUS`), run `npx tsx scripts/vps-reencrypt-credentials.ts`. It re-encrypts `oauth_credentials`, `users.totp_secret`, and the stored OAuth-app and AI-provider secrets, then tries to decrypt every one of them with the primary key only.
3. Keep every entry in `APP_ENCRYPTION_KEY_PREVIOUS` until the command exits 0 and prints `NOT on the primary key: {"oauthCredentials":0,"totpSecrets":0,"oauthApps":0}`. The "updated" counts are not that confirmation: a row whose concurrent-update retries were exhausted is skipped without an error. If the command exits 1, run it again; do not remove any fallback key.
4. After a clean result, remove `APP_ENCRYPTION_KEY_PREVIOUS`, restart the service, and run `npx tsx scripts/vps-reencrypt-credentials.ts --verify-only` (read-only). It must exit 0 again. Then confirm that a connected channel still syncs and a 2FA sign-in still works. If either fails, restore `APP_ENCRYPTION_KEY_PREVIOUS` and restart.

## Re-approval after the destination-account pinning release

The approval digest now includes the provider account ID of each connected destination. A digest from before the upgrade cannot verify which account was connected at review time. Plan for these changes after deployment.

- A pending review task for a post whose destinations have a connected account returns `STALE_REVIEW_REVISION` when approved. Submit a fresh review request for it.
- A scheduled post last written by an API token or AI agent and approved before the upgrade is returned to DRAFT with a notification when it comes due, instead of publishing. Re-approve it (or schedule it from a browser session) before its publish time.
- Browser-scheduled posts can still publish on schedule. Pending reviews linked to browser-authored posts can also become stale when a destination has a connected account.

Before deploying, review scheduled posts last written by a token or agent and all pending linked reviews for posts with connected destinations, including browser-authored posts. Request fresh approvals after the upgrade in time for the affected publish dates.

When the provider confirms an approved action made no write, the app saves recovery evidence with the specific reservation. A saved record allows retries or operator release after a restart. For Meta Ads, a transient rejection or a read-back that shows the opposite status leaves the approval consumed. If recovery evidence could not be saved, leave the reservation held and verify the campaign state directly in Meta before requesting fresh approval. Campaign operation markers remain active until cleanup commits or the stored no-write evidence proves the attempt finished.

A custom-cover post with an unverifiable older delivery receipt is held before publishing. This includes matching receipts on revisions in Trash. The Planner shows the reason, and MCP returns it in `get_approval_status` with `readyToExecute: false`. A due scheduled post on hold returns to Draft. Verify the affected destinations directly before trying again. If a held destination already has the post, do not publish the held post again: move it to Trash, and if other destinations still need the post, create a new post for only those destinations. (The API or a connected agent can instead remove the held destination from the pending publication; the Planner has no edit action for an existing post, and a post cannot be saved with no destinations.) For a replacement post, select only destinations where the original is absent. Exclude every destination where it is already live. Changing only the cover image of the held post does not release the hold.

## Automated Backup & Restore Verification

SQLite WAL mode requires consistent online snapshots rather than raw `cp` of the `.db` file while `voution-api.service` is writing.

1. **Daily online backup** — Install the SQLite CLI and check it with `sqlite3 --version`. Replace the placeholders below using the API unit's user, group, environment file and working directory from `systemctl cat voution-api.service`. Use the same working directory so relative database paths resolve correctly. Keep systemd environment files out of shell scripts.

   Save the script below as `voution-backup.sh`. Run `sudo install -d -o <service-user> -g <service-group> -m 0700 /var/backups/voution` and `sudo install -o root -g <service-group> -m 0750 voution-backup.sh /usr/local/bin/voution-backup.sh`.

   ```bash
   #!/usr/bin/env bash
   set -euo pipefail
   : "${SQLITE_DB_PATH:?SQLITE_DB_PATH must be set}"
   test -f "$SQLITE_DB_PATH"
   umask 077
   sqlite3 "$SQLITE_DB_PATH" ".backup '/var/backups/voution/voution-$(date -u +%Y%m%dT%H%M%SZ).sqlite'"
   ```

   ```ini
   # /etc/systemd/system/voution-backup.service
   [Unit]
   Description=Daily online SQLite backup for Voution

   [Service]
   Type=oneshot
   User=<service-user>
   Group=<service-group>
   EnvironmentFile=<api-environment-file>
   WorkingDirectory=<api-working-directory>
   ExecStart=/usr/local/bin/voution-backup.sh
   ```

   ```ini
   # /etc/systemd/system/voution-backup.timer
   [Unit]
   Description=Run Voution SQLite backup daily

   [Timer]
   OnCalendar=daily
   Persistent=true

   [Install]
   WantedBy=timers.target
   ```

   Enable with `sudo systemctl daemon-reload && sudo systemctl enable --now voution-backup.timer` (or, if scheduling via cron instead of systemd, load a dedicated shell-compatible environment file inside `/usr/local/bin/voution-backup.sh` and schedule `/usr/local/bin/voution-backup.sh` in crontab so cron never parses `%` characters).
2. **Off-host encrypted copy:** Sync the snapshot to encrypted off-host object storage (keeping `APP_ENCRYPTION_KEY` in a separate secret manager, never alongside the database dump). Retain at least 14 daily and 4 weekly snapshots.
3. **Monthly restore drill:** Restore the latest snapshot into an isolated staging path (for example `/tmp/voution-restore-drill.sqlite`), verify `sqlite3 /tmp/voution-restore-drill.sqlite "PRAGMA integrity_check;"` returns `ok`, load the backup's matching `APP_ENCRYPTION_KEY` (and `APP_ENCRYPTION_KEY_PREVIOUS` if credentials in that snapshot were encrypted under a previous key), and run `SQLITE_DB_PATH=/tmp/voution-restore-drill.sqlite npx tsx scripts/vps-reencrypt-credentials.ts --verify-readable` against the restored copy (never production) before confirming user/brand/order row counts match expectations. (Use `--verify-only` instead when confirming key retirement so only the primary key is accepted.)
4. **Standby Worker safety:** Keep `ENABLE_WORKER_CRON` unset (or `false`) on the standby Cloudflare Worker while `voution-api.service` is active so only one scheduler processes due posts. Optionally set a dedicated `MEDIA_UPLOAD_TOKEN_SECRET` (>= 24 chars) on both API and media services to isolate upload token signing from `MEDIA_SERVER_SECRET`.

## Rollback

If readiness, sign-in, or the scheduler check fails, check schema and credential-format compatibility before switching checkouts against a retained database. Starting with the SEC-16 hashed-token release, workspace saves and newly issued verification/invitation flows store API tokens, pending email verification tokens, and invitations as `sha256:` hashes; readers on SEC-16+ releases accept both legacy plaintext and `sha256:` hashes, while pre-SEC-16 checkouts match raw tokens only and cannot authenticate or redeem hashed credentials. Roll back in-place against a retained database only to a target revision that already supports `sha256:` credential verification. If rolling back to a pre-SEC-16 revision, restore the consistent pre-upgrade SQLite backup taken in Release step 3 (preserving the current database for reconciliation first) and review orders and publishing receipts created after that backup before resuming the scheduler. Otherwise, return the service to the previous compatible checkout and its matching `APP_REVISION`, then restart and repeat the verification.

### Flow compatibility and reconciliation

Before switching versions, pause webhook ingress at the proxy and let the current scheduler drain due work. Stop all scheduler processes before inspecting the same SQLite backup used for rollback. Run these checks on a database that has initialized the Flow tables.

```sql
SELECT status, COUNT(*) FROM pending_flow_deliveries
WHERE status IN ('PENDING', 'FAILED', 'SENDING', 'AMBIGUOUS') GROUP BY status;
SELECT COUNT(*) AS open_prompts FROM flow_contact_states
WHERE stage <> 'completed' AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now');
SELECT p.status, d.state, COUNT(*) FROM flow_dedupe_records d
JOIN pending_flow_deliveries p USING (delivery_key)
WHERE d.state = 'PENDING' AND p.status IN ('SENT', 'AMBIGUOUS') GROUP BY p.status, d.state;
SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN
  ('flow_require_capable_worker', 'flow_erase_brand', 'flow_erase_extension', 'flow_hold_cooldown');
```

- Keep the current Flow worker and webhook handler together. A release without prompt tokens, contact transitions and cooldown support cannot take over the retained queue. If work or open prompts remain, roll forward with a compatible build. The claim trigger blocks older workers from sending structured deliveries. It does not upgrade their inbound handlers.
- If a full downgrade is necessary, keep automations offline, preserve the current database and use the pre-upgrade backup. Reconcile receipts and replay brand and account erasures made after the backup before reopening access. Never restore erased records to production. Check that deleted brands have no contact states or flow ownership rows and that removed deliveries have no extensions.
- On return to this version, initialize Flow storage with a read of the affected contact or a Flow worker processing queued work. The migration repairs terminal reservations and recent stranded prompts. Repeat the checks above. Confirm all four triggers exist and the third query returns no rows. Investigate missing receipts against Meta before resuming ingress. Never requeue an uncertain send. Finite holds expire after the configured cooldown, while permanent holds remain until reconciled. A recipient can confirm an interrupted prompt with its original button or the exact reply code. Generic replies only continue legacy prompts without a code. A legacy button must still carry the matching offer revision.
- Reconnect existing Facebook Pages to grant `pages_manage_metadata`. Have a brand Owner or Admin enable the Page subscription and verify the account in Meta. If the connection changed during setup, reconcile the previous account there first.
