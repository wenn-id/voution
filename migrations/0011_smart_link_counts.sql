CREATE TABLE IF NOT EXISTS smart_link_counts (
  user_id INTEGER NOT NULL,
  link_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, link_id, metric)
);
