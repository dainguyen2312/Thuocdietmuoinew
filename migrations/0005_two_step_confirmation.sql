-- Apply exactly once after 0004. Legacy rows remain legacy and cannot use new confirmation.
ALTER TABLE orders ADD COLUMN workflow TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE orders ADD COLUMN final_payload_hash TEXT;
ALTER TABLE orders ADD COLUMN draft_at TEXT;
ALTER TABLE orders ADD COLUMN confirm_started_at TEXT;
