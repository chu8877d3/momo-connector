CREATE TABLE daily_snapshots (
  day TEXT PRIMARY KEY NOT NULL,
  captured_at TEXT NOT NULL,
  payload TEXT NOT NULL
);
