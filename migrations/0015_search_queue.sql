-- The primary database contains only ordinary tables and remains exportable.
CREATE TABLE search_index_queue (
  post_id TEXT PRIMARY KEY,
  generation TEXT NOT NULL DEFAULT (hex(randomblob(16))),
  enqueued_at TEXT NOT NULL
);
INSERT INTO search_index_queue (post_id, enqueued_at) SELECT id, updated_at FROM posts;
CREATE INDEX idx_search_queue_time ON search_index_queue(enqueued_at, post_id);
CREATE TRIGGER posts_queue_search_insert AFTER INSERT ON posts BEGIN
  INSERT INTO search_index_queue (post_id, enqueued_at) VALUES (NEW.id, NEW.updated_at)
    ON CONFLICT(post_id) DO UPDATE SET generation = hex(randomblob(16)), enqueued_at = excluded.enqueued_at;
END;
CREATE TRIGGER posts_queue_search_update AFTER UPDATE ON posts BEGIN
  INSERT INTO search_index_queue (post_id, enqueued_at) VALUES (NEW.id, NEW.updated_at)
    ON CONFLICT(post_id) DO UPDATE SET generation = hex(randomblob(16)), enqueued_at = excluded.enqueued_at;
END;
CREATE TRIGGER posts_queue_search_delete AFTER DELETE ON posts BEGIN
  INSERT INTO search_index_queue (post_id, enqueued_at) VALUES (OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ON CONFLICT(post_id) DO UPDATE SET generation = hex(randomblob(16)), enqueued_at = excluded.enqueued_at;
END;
