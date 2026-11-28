ALTER TABLE posts ADD COLUMN publish_at TEXT;
ALTER TABLE posts ADD COLUMN deleted_at TEXT;

CREATE INDEX idx_posts_scheduled ON posts(publish_at) WHERE status = 'draft' AND deleted_at IS NULL AND publish_at IS NOT NULL;
CREATE INDEX idx_posts_live_date ON posts(status, lang, pub_date DESC, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX idx_posts_trash ON posts(deleted_at, author_id);

CREATE TABLE post_revisions (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  saved_at TEXT NOT NULL,
  PRIMARY KEY (post_id, version)
);

-- The trigger runs inside the successful CAS update's transaction. Conflicting
-- writes never create a revision; restores, trash and Cron publication do.
CREATE TRIGGER posts_save_revision AFTER UPDATE ON posts
WHEN NEW.version > OLD.version
BEGIN
  INSERT INTO post_revisions (post_id, version, snapshot, saved_at)
  VALUES (OLD.id, OLD.version, json_object(
    'slug', OLD.slug, 'title', OLD.title, 'description', OLD.description,
    'body', OLD.body, 'pubDate', OLD.pub_date, 'tags', json(OLD.tags),
    'lang', OLD.lang, 'cover', OLD.cover, 'coverAlt', OLD.cover_alt,
    'featured', json(CASE WHEN OLD.featured = 1 THEN 'true' ELSE 'false' END),
    'series', OLD.series, 'translationKey', OLD.translation_key
  ), OLD.updated_at);
  -- Retain at most 20 versions and 4 MiB per article, including large code posts.
  DELETE FROM post_revisions WHERE post_id = NEW.id AND version IN (
    SELECT version FROM (
      SELECT version, row_number() OVER (ORDER BY version DESC) AS position,
        sum(length(CAST(snapshot AS BLOB))) OVER (ORDER BY version DESC) AS bytes
      FROM post_revisions WHERE post_id = NEW.id
    ) WHERE position > 20 OR bytes > 4194304
  );
END;

CREATE TABLE post_preview_tokens (
  token_hash TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  UNIQUE(post_id, created_by)
);
CREATE INDEX idx_post_preview_expiry ON post_preview_tokens(expires_at);
CREATE TRIGGER posts_revoke_previews AFTER UPDATE OF deleted_at ON posts
WHEN NEW.deleted_at IS NOT NULL
BEGIN
  DELETE FROM post_preview_tokens WHERE post_id = NEW.id;
END;
