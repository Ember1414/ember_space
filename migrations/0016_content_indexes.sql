CREATE INDEX idx_posts_featured_live ON posts(lang, pub_date DESC, created_at DESC)
  WHERE status = 'published' AND deleted_at IS NULL AND featured = 1;

CREATE TABLE post_tags (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (post_id, tag)
);
CREATE INDEX idx_post_tags_lookup ON post_tags(tag, post_id);
INSERT OR IGNORE INTO post_tags(post_id, tag) SELECT p.id, j.value FROM posts p, json_each(p.tags) j;
CREATE TRIGGER posts_index_tags_insert AFTER INSERT ON posts BEGIN
  INSERT OR IGNORE INTO post_tags(post_id, tag) SELECT NEW.id, value FROM json_each(NEW.tags);
END;
CREATE TRIGGER posts_index_tags_update AFTER UPDATE OF tags ON posts WHEN NEW.tags <> OLD.tags BEGIN
  DELETE FROM post_tags WHERE post_id = NEW.id;
  INSERT OR IGNORE INTO post_tags(post_id, tag) SELECT NEW.id, value FROM json_each(NEW.tags);
END;
