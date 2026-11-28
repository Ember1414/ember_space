-- Each language can curate a repository once, including hidden projects.
ALTER TABLE projects ADD COLUMN repo_key TEXT;

-- Existing repository links are HTTP(S) URLs. Ignore query strings, fragments,
-- trailing slashes and the optional Git suffix, as repositoryUrlKey does.
WITH links AS (
  SELECT id, substr(repo_url, instr(repo_url, '://') + 3) AS address
  FROM projects WHERE lower(repo_url) LIKE 'http://%' OR lower(repo_url) LIKE 'https://%'
), paths AS (
  SELECT id, lower(rtrim(
    substr(address, 1, instr(address || '?', '?') - 1), '/'
  )) AS address FROM links
), clean AS (
  SELECT id, rtrim(substr(address, 1, instr(address || '#', '#') - 1), '/') AS address FROM paths
)
UPDATE projects SET repo_key = (
  SELECT CASE WHEN address LIKE '%.git' THEN substr(address, 1, length(address) - 4) ELSE address END
  FROM clean WHERE clean.id = projects.id
);

CREATE UNIQUE INDEX idx_projects_repository_lang ON projects(repo_key, lang) WHERE repo_key IS NOT NULL;
