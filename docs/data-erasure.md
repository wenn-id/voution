# Permanent account and brand deletion

These irreversible operations are for trusted operators using D1PlatformRepository on D1 or SQLite. No HTTP endpoint is exposed. Ordinary profile removal remains reversible.

1. Verify the request and ownership, check retention obligations including invoices, and pause writes, jobs, uploads and webhook delivery for the affected account. Deploy the updated VPS daemon first if applicable.
2. Use the configured repository and its matching storage bindings. Call `await repo.deleteBrand(userId, blogId, env)` after soft deletion, or `await repo.deleteUser(userId, env)` for the entire account. Account deletion includes billing records. Brand deletion revokes invitations that include the removed brand. Reissue any needed invitations for retained brands.
3. The database batch includes external object keys for later deletion. The return value is the global number of pending objects. Run `await repo.drainMediaErasure(env)` repeatedly until zero. Each call attempts up to 20 objects. If progress stops, check the bucket binding, daemon availability, storage permissions and secret before retrying. Keep the queue intact.
4. Verify the account or brand and associated objects are gone before resuming traffic. Separately handle backups, third-party provider data, logs, unlinked historical receipts, incomplete multipart uploads and any copies held in other owners' workspaces. This operation covers linked application records and registered media only.
