-- First-party operational audit of confirmed WEB orders. No click IDs, contact details
-- or Google account data; browser callback is not Google Ads conversion credit.
CREATE TABLE IF NOT EXISTS order_measurement_diagnostics (
  submission_id TEXT PRIMARY KEY REFERENCES orders(submission_id),
  status TEXT NOT NULL CHECK(status IN ('not_granted','queued','tag_callback')),
  rank INTEGER NOT NULL CHECK(rank BETWEEN 1 AND 3),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
