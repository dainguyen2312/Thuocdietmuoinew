-- Migration applied once; execute after 0001.
ALTER TABLE orders ADD COLUMN order_mode TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE orders ADD COLUMN pos_custom_id TEXT;
ALTER TABLE orders ADD COLUMN pos_id TEXT;
ALTER TABLE orders ADD COLUMN pos_status INTEGER;
ALTER TABLE orders ADD COLUMN accepted_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS orders_pos_custom_id ON orders(pos_custom_id);
