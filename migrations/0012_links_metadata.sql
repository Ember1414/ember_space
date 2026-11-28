-- 网摘展示元数据：图标、类型、标签、精选、排序、可见性和健康状态。
ALTER TABLE links ADD COLUMN icon_url TEXT;
ALTER TABLE links ADD COLUMN link_type TEXT NOT NULL DEFAULT 'website';
ALTER TABLE links ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE links ADD COLUMN featured INTEGER NOT NULL DEFAULT 0;
ALTER TABLE links ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 99;
ALTER TABLE links ADD COLUMN visible INTEGER NOT NULL DEFAULT 1;
ALTER TABLE links ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE links ADD COLUMN last_checked_at TEXT;
ALTER TABLE links ADD COLUMN last_check_status INTEGER;

CREATE INDEX IF NOT EXISTS idx_links_public_order
  ON links(visible, status, category, featured DESC, sort_order ASC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_links_type ON links(link_type);
