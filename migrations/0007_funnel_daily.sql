-- Anonymous, approximate first-party counters. No user/session IDs, contact
-- data, URL, referrer, IP, browser fingerprint, or per-visit records.
CREATE TABLE IF NOT EXISTS funnel_daily (
  day_vn TEXT NOT NULL,
  event TEXT NOT NULL CHECK(event IN ('page_open','scroll_25','scroll_50','scroll_75','scroll_90','cta_click','order_view','form_start','review_open','confirm_click','receipt_shown')),
  count INTEGER NOT NULL DEFAULT 0 CHECK(count BETWEEN 0 AND 5000),
  PRIMARY KEY (day_vn,event)
) WITHOUT ROWID;
