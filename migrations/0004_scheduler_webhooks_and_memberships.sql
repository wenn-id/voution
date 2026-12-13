-- BeeloftMetric Scheduled Posts Index, Plan Expiry Index, Webhook Deduplication, and Collaborator Brand Memberships
-- Idempotent DDL and backfill only (safe to re-run across deployments)

CREATE TABLE IF NOT EXISTS scheduled_posts (
  post_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  blog_id INTEGER NOT NULL,
  scheduled_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'SCHEDULED',
  claimed_at TEXT,
  claim_token TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scheduled_posts_due
  ON scheduled_posts(status, scheduled_at);

CREATE INDEX IF NOT EXISTS idx_scheduled_posts_user
  ON scheduled_posts(user_id, status);

CREATE TABLE IF NOT EXISTS user_plan_expiries (
  user_id INTEGER PRIMARY KEY,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_plan_expiries_at
  ON user_plan_expiries(expires_at);

CREATE TABLE IF NOT EXISTS processed_webhook_events (
  event_key TEXT PRIMARY KEY,
  network TEXT NOT NULL,
  blog_id INTEGER NOT NULL,
  received_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_processed_webhook_received
  ON processed_webhook_events(received_at);

CREATE TABLE IF NOT EXISTS brand_memberships (
  user_id INTEGER NOT NULL,
  owner_user_id INTEGER NOT NULL,
  blog_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, blog_id)
);

CREATE INDEX IF NOT EXISTS idx_brand_memberships_owner
  ON brand_memberships(owner_user_id, user_id);

CREATE INDEX IF NOT EXISTS idx_oauth_credentials_account
  ON oauth_credentials(network, account_id);

INSERT OR IGNORE INTO user_plan_expiries (user_id, expires_at)
SELECT
  user_id,
  COALESCE(
    CASE
      WHEN json_extract(workspace_json, '$.user.trialActive') = 1
      THEN json_extract(workspace_json, '$.user.trialEndsAt')
      ELSE json_extract(workspace_json, '$.user.validUntil')
    END,
    '2099-12-31T23:59:59.000Z'
  )
FROM users
WHERE role != 'ADMIN' AND plan != 'FREE' AND status = 'ACTIVE' AND json_valid(workspace_json);
