-- Migration 0013: Add missing hot-path indexes for verification_token, public_smartlinks, and public_studio_reports (DB-07)
CREATE INDEX IF NOT EXISTS idx_users_verification_token
  ON users(verification_token) WHERE verification_token IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_public_smartlinks_user
  ON public_smartlinks(user_id);

CREATE INDEX IF NOT EXISTS idx_public_studio_reports_user
  ON public_studio_reports(user_id);
