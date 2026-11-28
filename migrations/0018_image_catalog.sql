-- Object bytes remain in KV/R2; D1 supplies stable upload order and pagination.
CREATE TABLE image_catalog (
  storage TEXT NOT NULL,
  key TEXT NOT NULL,
  uploaded_at TEXT,
  sort_at TEXT NOT NULL,
  byte_size INTEGER,
  deleted_at TEXT,
  PRIMARY KEY (storage, key)
);
CREATE INDEX idx_image_catalog_order ON image_catalog(storage, sort_at DESC, key DESC) WHERE deleted_at IS NULL;
CREATE TABLE image_catalog_progress (
  storage TEXT PRIMARY KEY,
  cursor TEXT,
  complete INTEGER NOT NULL DEFAULT 0
);
