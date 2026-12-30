CREATE TABLE IF NOT EXISTS orders (
  submission_id TEXT PRIMARY KEY,
  payload_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT NOT NULL,
  pack INTEGER NOT NULL CHECK(pack IN (1,2,3)),
  total INTEGER NOT NULL CHECK(total IN (209000,298000,397000)),
  attribution TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL DEFAULT 'pending_pos',
  notify_state TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS orders_state ON orders(state, created_at);
