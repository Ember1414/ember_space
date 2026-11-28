-- Disposable public-content index, deliberately separate from encrypted backups.
CREATE TABLE search_documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT NOT NULL,
  source_version INTEGER NOT NULL
);
CREATE VIRTUAL TABLE posts_fts USING fts5(title, description, body, tags,
  content='search_documents', content_rowid='rowid', tokenize='trigram');
CREATE TRIGGER search_documents_insert AFTER INSERT ON search_documents BEGIN
  INSERT INTO posts_fts(rowid, title, description, body, tags) VALUES (NEW.rowid, NEW.title, NEW.description, NEW.body, NEW.tags);
END;
CREATE TRIGGER search_documents_delete AFTER DELETE ON search_documents BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, title, description, body, tags) VALUES ('delete', OLD.rowid, OLD.title, OLD.description, OLD.body, OLD.tags);
END;
CREATE TRIGGER search_documents_update AFTER UPDATE ON search_documents BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, title, description, body, tags) VALUES ('delete', OLD.rowid, OLD.title, OLD.description, OLD.body, OLD.tags);
  INSERT INTO posts_fts(rowid, title, description, body, tags) VALUES (NEW.rowid, NEW.title, NEW.description, NEW.body, NEW.tags);
END;
