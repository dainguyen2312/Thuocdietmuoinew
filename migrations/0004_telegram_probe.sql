-- One explicitly requested Telegram connectivity probe per isolated D1 database.
CREATE TABLE IF NOT EXISTS integration_probes (
  probe_key TEXT PRIMARY KEY CHECK(probe_key='telegram_connection'),
  submission_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('sending','sent','review_required')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
