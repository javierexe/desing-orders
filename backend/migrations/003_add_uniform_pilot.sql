BEGIN;

ALTER TABLE order_items ADD COLUMN IF NOT EXISTS uniform_variant JSON;

CREATE TABLE IF NOT EXISTS uniform_submissions (
    request_id VARCHAR(36) PRIMARY KEY,
    fingerprint VARCHAR(64) NOT NULL,
    order_code VARCHAR(30) NOT NULL,
    total_price INTEGER NOT NULL
);

COMMIT;
