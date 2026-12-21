CREATE TABLE IF NOT EXISTS notepad_previews (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  target TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  payload TEXT
);
