-- Run as one migration with scheduler writes paused.
CREATE TABLE scheduled_posts_scoped (
    post_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    scheduled_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'SCHEDULED',
    claimed_at TEXT,
    claim_token TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, post_id)
  );
INSERT INTO scheduled_posts_scoped SELECT * FROM scheduled_posts;
DROP TABLE scheduled_posts;
ALTER TABLE scheduled_posts_scoped RENAME TO scheduled_posts;
CREATE INDEX IF NOT EXISTS idx_scheduled_posts_due ON scheduled_posts(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_scheduled_posts_user ON scheduled_posts(user_id, status);
CREATE TABLE autolist_schedules_scoped (
    autolist_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    next_run_at TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, autolist_id)
  );
INSERT INTO autolist_schedules_scoped SELECT * FROM autolist_schedules;
DROP TABLE autolist_schedules;
ALTER TABLE autolist_schedules_scoped RENAME TO autolist_schedules;
CREATE INDEX IF NOT EXISTS idx_autolist_schedules_due ON autolist_schedules(active, next_run_at);
