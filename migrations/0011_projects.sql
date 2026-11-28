-- Curated project catalog. Production project presentation is managed in D1;
-- src/content/projects remains the local/import fallback.
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT 'zh' CHECK (lang IN ('zh', 'en')),
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  cover TEXT,
  cover_alt TEXT,
  repo_url TEXT,
  demo_url TEXT,
  docs_url TEXT,
  project_type TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  year INTEGER NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  highlights TEXT NOT NULL DEFAULT '[]',
  featured INTEGER NOT NULL DEFAULT 0 CHECK (featured IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 99,
  visible INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
  owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (slug, lang)
);

CREATE INDEX IF NOT EXISTS idx_projects_lang_visible_order
  ON projects(lang, visible, featured DESC, sort_order ASC, year DESC);
CREATE INDEX IF NOT EXISTS idx_projects_owner_visible
  ON projects(owner_id, visible);

-- Seed the three existing curated projects. Re-running the migration is safe.
INSERT INTO projects (
  id, slug, lang, name, summary, body, cover, cover_alt, repo_url, demo_url, docs_url,
  project_type, status, role, year, tags, highlights, featured, sort_order, visible,
  owner_id, version, created_at, updated_at
) VALUES
  (
    'project-st7789-portable-driver', 'st7789-portable-driver', 'zh',
    'ST7789 Portable Driver',
    '面向 240×320 RGB565 SPI 彩屏的可移植纯 C 驱动，用少量硬件接口适配不同 MCU。',
    '项目将屏幕控制逻辑与 MCU 硬件访问拆开。移植到新平台时，只需实现延时、SPI 发送和 GPIO 控制接口，不需要修改驱动主体。',
    NULL, NULL, 'https://github.com/Ember1414/ST7789-Portable-Driver', NULL, NULL,
    'Embedded', '开源维护中', '驱动设计与实现', 2026,
    '["Embedded","C","SPI"]',
    '["通过 6 个 port 函数隔离 MCU 与 HAL 依赖","支持 DMA 传输、四方向旋转和完整绘图 API","提供 STM32 HAL 参考实现与中英文字库"]',
    1, 1, 1, NULL, 1, '2026-11-28T00:00:00.000Z', '2026-11-28T00:00:00.000Z'
  ),
  (
    'project-mpu6050-dmp-portable', 'mpu6050-dmp-portable', 'zh',
    'MPU6050 DMP Portable',
    '基于 InvenSense DMP 固件的可移植姿态传感器驱动，直接输出 Pitch、Roll 与 Yaw。',
    '驱动把 DMP 初始化、FIFO 读取和姿态解算封装为紧凑的公共 API，并保留安装方向和采样参数的配置入口。',
    NULL, NULL, 'https://github.com/Ember1414/MPU6050-DMP-Portable', NULL, NULL,
    'Embedded', '开源维护中', '驱动封装与移植', 2026,
    '["Embedded","C","I2C"]',
    '["通过 4 个 port 函数隔离平台差异","使用 DMP 完成姿态解算并输出欧拉角","包含自动校准与 STM32 HAL 参考实现"]',
    1, 2, 1, NULL, 1, '2026-11-28T00:00:00.000Z', '2026-11-28T00:00:00.000Z'
  ),
  (
    'project-ember-space', 'ember-space', 'zh',
    'Ember 余烬',
    '使用 Astro 与 Cloudflare Pages 构建的双语博客，包含本地搜索、评论和 RSS。',
    '这个站点既是写作空间，也是动态内容架构、可访问性和轻量前端实践的长期实验场。',
    NULL, NULL, 'https://github.com/Ember1414/ember_space', 'https://ember-space.pages.dev', NULL,
    'Web', '持续更新', '设计、开发与写作', 2026,
    '["Astro","Cloudflare","Pagefind"]',
    '["Markdown 驱动的文章与项目内容模型","Pagefind 浏览器端全文搜索","Cloudflare Pages 部署与 GitHub Discussions 评论"]',
    1, 3, 1, NULL, 1, '2026-11-28T00:00:00.000Z', '2026-11-28T00:00:00.000Z'
  )
ON CONFLICT (slug, lang) DO NOTHING;
