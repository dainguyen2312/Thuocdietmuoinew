-- Apply exactly once after 0002. Only fixed-label diagnostics for marked test orders.
ALTER TABLE orders ADD COLUMN pos_test_diagnostic TEXT;
