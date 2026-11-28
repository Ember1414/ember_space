import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { basename, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const wranglerEntry = join(projectRoot, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const pagesDirectory = join(projectRoot, 'dist-pages');
const workerEntry = join(pagesDirectory, '_worker.js');
const temporaryPrefix = 'ember-pages-smoke-';
const requestTimeoutMs = 15_000;

function usage() {
  console.log(`Usage: node scripts/smoke-pages.mjs [--port PORT]

Runs the Cloudflare Pages/D1 smoke suite against an isolated temporary local
Wrangler state directory. Run \`npm run build\` first so dist-pages is current.`);
}

function parseArguments(argv) {
  let port;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      usage();
      process.exit(0);
    }
    if (argument === '--port') {
      const value = Number(argv[index + 1]);
      if (!Number.isSafeInteger(value) || value < 1 || value > 65_535) {
        throw new Error('--port must be an integer between 1 and 65535.');
      }
      port = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${argument}`);
  }
  return { port };
}

function randomSecret(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

function appendLog(current, chunk) {
  const next = current + chunk.toString();
  return next.length > 40_000 ? next.slice(-40_000) : next;
}

async function runProcess(command, args, label, options = {}) {
  const child = spawn(command, args, {
    cwd: projectRoot,
    env: { ...process.env, CI: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    ...options,
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output = appendLog(output, chunk); });
  child.stderr.on('data', (chunk) => { output = appendLog(output, chunk); });

  const exitCode = await new Promise((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolveExit(code ?? signal ?? 'unknown'));
  });
  if (exitCode !== 0) {
    throw new Error(`${label} failed (${exitCode}).\n${output.trim()}`);
  }
  return output;
}

function runWrangler(args, label, options) {
  return runProcess(process.execPath, [wranglerEntry, ...args], label, options);
}

async function availablePort(requestedPort) {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen(requestedPort ?? 0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : null;
      server.close((error) => {
        if (error) reject(error);
        else if (port) resolvePort(port);
        else reject(new Error('Could not reserve a local port.'));
      });
    });
  });
}

function startPagesServer({ port, inspectorPort, stateDirectory, runtimeDirectory, maintenanceConfig }) {
  const args = [
    wranglerEntry,
    ...(maintenanceConfig ? ['dev', '--config', maintenanceConfig, '--test-scheduled'] : ['pages', 'dev', pagesDirectory]),
    '--ip',
    '127.0.0.1',
    '--port',
    String(port),
    '--inspector-port',
    String(inspectorPort),
    '--persist-to',
    stateDirectory,
    '--log-level',
    'warn',
  ];
  const child = spawn(process.execPath, args, {
    cwd: runtimeDirectory,
    env: { ...process.env, CI: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output = appendLog(output, chunk); });
  child.stderr.on('data', (chunk) => { output = appendLog(output, chunk); });
  child.on('error', (error) => { output = appendLog(output, `${error.stack ?? error.message}\n`); });
  child.serverOutput = () => output.trim();
  return child;
}

async function stopPagesServer(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;

  const exited = new Promise((resolveExit) => child.once('exit', resolveExit));
  child.kill('SIGTERM');
  const graceful = await Promise.race([
    exited.then(() => true),
    new Promise((resolveWait) => setTimeout(() => resolveWait(false), 5_000)),
  ]);
  if (graceful || child.exitCode !== null || child.signalCode !== null) return;

  if (process.platform === 'win32' && child.pid) {
    await runProcess('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], 'Stopping Wrangler').catch(() => undefined);
  } else {
    child.kill('SIGKILL');
  }
  await Promise.race([exited, new Promise((resolveWait) => setTimeout(resolveWait, 5_000))]);
}

async function waitForServer(baseUrl, child) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Wrangler exited before becoming ready.\n${child.serverOutput()}`);
    }
    try {
      const response = await fetch(new URL('/_worker.js', baseUrl), {
        signal: AbortSignal.timeout(1_000),
        redirect: 'manual',
      });
      if (response.status === 404) return;
    } catch {
      // The socket is expected to reject until workerd is listening.
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  }
  throw new Error(`Wrangler did not become ready within 30 seconds.\n${child.serverOutput()}`);
}

function cookieFrom(response) {
  const setCookie = response.headers.get('set-cookie');
  const cookie = setCookie?.match(/^([^=;]+=[^;]*)/)?.[1];
  assert.ok(cookie, 'Login response did not set a session cookie.');
  return cookie;
}

async function request(baseUrl, pathname, options = {}) {
  const method = options.method ?? 'GET';
  const headers = new Headers(options.headers);
  headers.set('accept', options.accept ?? '*/*');
  if (options.cookie) headers.set('cookie', options.cookie);
  if (options.csrf) headers.set('x-csrf-token', options.csrf);
  if (!['GET', 'HEAD'].includes(method) && options.origin !== false) {
    headers.set('origin', options.origin ?? new URL(baseUrl).origin);
  }
  let body = options.body;
  if (options.json !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(options.json);
  }

  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body,
    redirect: options.redirect ?? 'follow',
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
  const text = await response.text();
  let data;
  if (response.headers.get('content-type')?.includes('application/json')) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`${method} ${pathname} returned invalid JSON: ${text.slice(0, 500)}`);
    }
  }
  return { response, status: response.status, text, data };
}

function expectStatus(result, expected, label) {
  assert.equal(
    result.status,
    expected,
    `${label}: expected HTTP ${expected}, received ${result.status}. Body: ${result.text.slice(0, 500)}`,
  );
}

async function check(label, action) {
  await action();
  console.log(`[smoke] ok - ${label}`);
}

function postInput({ slug, title, body, status = 'draft' }) {
  return {
    slug,
    title,
    description: `Description for ${title}`,
    body,
    pubDate: new Date().toISOString().slice(0, 10),
    tags: ['smoke-test'],
    lang: 'zh',
    featured: false,
    status,
  };
}

async function runSmoke(baseUrl, fixture, maintenanceUrl, runtimeDirectory, stateDirectory) {
  const state = {
    editorId: null,
    projectId: null,
    projectVersion: null,
    editorPostId: null,
    editorPostVersion: null,
    ownerPostId: null,
    ownerPostVersion: null,
  };
  let owner;
  let editor;

  await check('private build paths return 404', async () => {
    for (const pathname of [
      '/_worker.js',
      '/_server',
      '/_server/',
      '/_server/entry.mjs',
      '/%5fserver/entry.mjs',
      '/_server%2fentry.mjs',
      '//_server/entry.mjs',
    ]) {
      const result = await request(baseUrl, pathname, { redirect: 'manual' });
      expectStatus(result, 404, pathname);
      assert.doesNotMatch(result.text, /import\s+application|export\s+default/);
    }
  });

  await check('admin pages deny framing', async () => {
    const result = await request(baseUrl, '/admin/login/');
    expectStatus(result, 200, 'admin login page');
    assert.equal(result.response.headers.get('content-security-policy'), "frame-ancestors 'none'");
    assert.equal(result.response.headers.get('x-frame-options'), 'DENY');
  });

  await check('link read failures return an unavailable response in both languages', async () => {
    await runWrangler(['d1', 'execute', 'ember-db', '--local', '--persist-to', stateDirectory,
      '--command', 'ALTER TABLE links RENAME TO unavailable_links'], 'Simulate a link table failure', { cwd: runtimeDirectory });
    try {
      for (const path of ['/links/', '/en/links/']) {
        const page = await request(baseUrl, path);
        expectStatus(page, 503, 'unavailable link catalog');
        assert.ok(page.response.headers.get('cache-control').includes('no-store'));
      }
    } finally {
      await runWrangler(['d1', 'execute', 'ember-db', '--local', '--persist-to', stateDirectory,
        '--command', 'ALTER TABLE unavailable_links RENAME TO links'], 'Restore link table', { cwd: runtimeDirectory });
    }
  });

  await check('setup rejects an untrusted origin without side effects', async () => {
    const result = await request(baseUrl, '/api/auth/setup', {
      method: 'POST',
      origin: 'https://attacker.invalid',
      json: fixture.ownerSetup,
    });
    expectStatus(result, 403, 'untrusted setup origin');
  });

  await check('owner setup succeeds once and then becomes unavailable', async () => {
    const created = await request(baseUrl, '/api/auth/setup', { method: 'POST', json: fixture.ownerSetup });
    expectStatus(created, 201, 'owner setup');
    assert.equal(created.data?.user?.role, 'owner');
    assert.equal(created.data?.user?.email, fixture.ownerEmail);

    const repeated = await request(baseUrl, '/api/auth/setup', {
      method: 'POST',
      json: {
        ...fixture.ownerSetup,
        username: `second-owner-${fixture.runId}@example.test`,
        displayName: 'Second Smoke Owner',
        password: `Second-${randomSecret(18)}!1a`,
      },
    });
    expectStatus(repeated, 409, 'repeated owner setup');
  });

  await check('owner login creates an authenticated CSRF session', async () => {
    const result = await request(baseUrl, '/api/auth/login', {
      method: 'POST',
      json: { username: fixture.ownerEmail, password: fixture.ownerPassword },
    });
    expectStatus(result, 200, 'owner login');
    assert.equal(result.data?.user?.role, 'owner');
    assert.ok(result.data?.csrfToken);
    owner = { cookie: cookieFrom(result.response), csrf: result.data.csrfToken };
  });

  await check('authenticated writes reject missing CSRF and mismatched Origin', async () => {
    const body = { email: fixture.editorEmail, expiresIn: 3600 };
    const missingCsrf = await request(baseUrl, '/api/invites', {
      method: 'POST',
      cookie: owner.cookie,
      json: body,
    });
    expectStatus(missingCsrf, 403, 'missing CSRF');

    const wrongOrigin = await request(baseUrl, '/api/invites', {
      method: 'POST',
      cookie: owner.cookie,
      csrf: owner.csrf,
      origin: 'https://attacker.invalid',
      json: body,
    });
    expectStatus(wrongOrigin, 403, 'mismatched Origin');
  });

  let inviteToken;
  await check('owner creates an editor invitation', async () => {
    const result = await request(baseUrl, '/api/invites', {
      method: 'POST',
      cookie: owner.cookie,
      csrf: owner.csrf,
      json: { email: fixture.editorEmail, expiresIn: 3600 },
    });
    expectStatus(result, 201, 'create invitation');
    assert.equal(result.data?.invite?.email, fixture.editorEmail);
    assert.ok(result.data?.token);
    inviteToken = result.data.token;
  });

  await check('invitation can be accepted exactly once', async () => {
    const pathname = `/api/invites/${encodeURIComponent(inviteToken)}/accept`;
    const body = {
      email: fixture.editorEmail,
      displayName: fixture.editorDisplayName,
      password: fixture.editorPassword,
    };
    const accepted = await request(baseUrl, pathname, { method: 'POST', json: body });
    expectStatus(accepted, 201, 'accept invitation');
    assert.equal(accepted.data?.user?.role, 'editor');
    state.editorId = accepted.data.user.id;

    const repeated = await request(baseUrl, pathname, { method: 'POST', json: body });
    expectStatus(repeated, 410, 'reuse invitation');
  });

  await check('editor login succeeds', async () => {
    const result = await request(baseUrl, '/api/auth/login', {
      method: 'POST',
      json: { username: fixture.editorEmail, password: fixture.editorPassword },
    });
    expectStatus(result, 200, 'editor login');
    assert.equal(result.data?.user?.role, 'editor');
    editor = { cookie: cookieFrom(result.response), csrf: result.data.csrfToken };
  });

  await check('project management is owner-only and owner changes are public immediately', async () => {
    const editorList = await request(baseUrl, '/api/projects', { cookie: editor.cookie });
    expectStatus(editorList, 403, 'editor project listing');
    expectStatus(await request(baseUrl, '/admin/projects/', { cookie: editor.cookie }), 403, 'editor project admin page');
    expectStatus(await request(baseUrl, '/admin/projects/'), 401, 'anonymous project admin page');

    const created = await request(baseUrl, '/api/projects', {
      method: 'POST',
      cookie: owner.cookie,
      csrf: owner.csrf,
      json: {
        slug: fixture.projectSlug,
        lang: 'zh',
        name: fixture.projectName,
        summary: `Summary for ${fixture.projectName}`,
        body: '# Smoke project',
        projectType: 'Test',
        status: '持续验证',
        role: '测试所有者权限',
        year: 2026,
        tags: ['Smoke'],
        highlights: ['Owner-only project management'],
        featured: false,
        sortOrder: 99,
        visible: true,
      },
    });
    expectStatus(created, 201, 'owner project creation');
    assert.equal(created.data?.project?.name, fixture.projectName);
    state.projectId = created.data.project.id;
    state.projectVersion = created.data.project.version;
    const publicDetail = await request(baseUrl, `/projects/${fixture.projectSlug}/?smoke=${fixture.runId}`);
    expectStatus(publicDetail, 200, 'new project public detail');
    assert.ok(publicDetail.text.includes(fixture.projectName), 'New project is absent from the public detail page.');

    const editorWrite = await request(baseUrl, `/api/projects/${state.projectId}`, {
      method: 'PATCH',
      cookie: editor.cookie,
      csrf: editor.csrf,
      json: { expectedVersion: state.projectVersion, name: 'Unauthorized project edit' },
    });
    expectStatus(editorWrite, 403, 'editor project update');

    const updated = await request(baseUrl, `/api/projects/${state.projectId}`, {
      method: 'PATCH',
      cookie: owner.cookie,
      csrf: owner.csrf,
      json: {
        expectedVersion: state.projectVersion,
        slug: fixture.projectSlug,
        lang: 'zh',
        name: `${fixture.projectName} Updated`,
        summary: 'Updated smoke project summary',
        body: '# Updated smoke project',
        projectType: 'Test',
        status: '已验证',
        role: '测试所有者权限',
        year: 2026,
        tags: ['Smoke', 'Updated'],
        highlights: ['Public content changes without a redeploy'],
        featured: true,
        sortOrder: 1,
        visible: true,
      },
    });
    expectStatus(updated, 200, 'owner project update');
    assert.equal(updated.data?.project?.version, state.projectVersion + 1);
    state.projectVersion = updated.data.project.version;

    const updatedDetail = await request(baseUrl, `/projects/${fixture.projectSlug}/?smoke=${fixture.runId}`);
    expectStatus(updatedDetail, 200, 'updated project public detail');
    assert.ok(updatedDetail.text.includes('Updated smoke project summary'), 'Updated project summary is absent from the public page.');

    const projectIndex = await request(baseUrl, '/projects/?q=Smoke&type=Test');
    expectStatus(projectIndex, 200, 'updated project index');
    assert.ok(projectIndex.text.includes('Updated smoke project summary'), 'Updated project missing from project index.');
    const projectHome = await request(baseUrl, '/');
    assert.ok(projectHome.text.includes(`${fixture.projectName} Updated`), 'Featured project missing from homepage.');
    const staleProject = await request(baseUrl, `/api/projects/${state.projectId}`, {
      method: 'PATCH', cookie: owner.cookie, csrf: owner.csrf,
      json: { name: 'Stale project', expectedVersion: state.projectVersion - 1 },
    });
    expectStatus(staleProject, 409, 'stale project edit');
    const english = await request(baseUrl, `/api/projects/${state.projectId}`, {
      method: 'PATCH', cookie: owner.cookie, csrf: owner.csrf,
      json: { lang: 'en', expectedVersion: state.projectVersion },
    });
    expectStatus(english, 200, 'English project update');
    state.projectVersion = english.data.project.version;
    const englishDetail = await request(baseUrl, `/en/projects/${fixture.projectSlug}/`);
    expectStatus(englishDetail, 200, 'English project without a cover');

    const hidden = await request(baseUrl, `/api/projects/${state.projectId}`, {
      method: 'DELETE',
      cookie: owner.cookie,
      csrf: owner.csrf,
      json: { expectedVersion: state.projectVersion },
    });
    expectStatus(hidden, 200, 'owner project hide');
    const hiddenDetail = await request(baseUrl, `/en/projects/${fixture.projectSlug}/?smoke=${fixture.runId}`);
    expectStatus(hiddenDetail, 404, 'hidden project public detail');

    const catalog = await request(baseUrl, '/api/projects', { cookie: owner.cookie });
    const seeded = catalog.data.projects.find((project) => project.slug === 'ember-space');
    const hideSeeded = await request(baseUrl, `/api/projects/${seeded.id}`, {
      method: 'DELETE', cookie: owner.cookie, csrf: owner.csrf, json: { expectedVersion: seeded.version },
    });
    expectStatus(hideSeeded, 200, 'hiding a migrated Markdown project');
    expectStatus(await request(baseUrl, '/projects/ember-space/'), 404, 'hidden project must not revive from Markdown');
    const hiddenIndex = await request(baseUrl, '/projects/');
    assert.ok(!hiddenIndex.text.includes('https://github.com/Ember1414/ember_space'), 'Hidden project revived as an automatic repository.');
    const restoreSeeded = await request(baseUrl, `/api/projects/${seeded.id}`, {
      method: 'PATCH', cookie: owner.cookie, csrf: owner.csrf,
      json: { visible: true, expectedVersion: seeded.version + 1 },
    });
    expectStatus(restoreSeeded, 200, 'restore migrated project');
  });

  await check('only the owner can edit bilingual project page introductions', async () => {
    expectStatus(await request(baseUrl, '/api/projects/settings', { cookie: editor.cookie }), 403, 'editor project settings read');
    const original = await request(baseUrl, '/api/projects/settings', { cookie: owner.cookie });
    expectStatus(original, 200, 'owner project settings read');
    for (const lang of ['zh', 'en']) {
      const text = `Project introduction ${fixture.runId} ${lang}`;
      const saved = await request(baseUrl, '/api/projects/settings', {
        method: 'PUT', cookie: owner.cookie, csrf: owner.csrf, json: { lang, title: `Projects ${lang}`, intro: text },
      });
      expectStatus(saved, 200, 'save project page introduction');
      const page = await request(baseUrl, `${lang === 'en' ? '/en' : ''}/projects/`);
      expectStatus(page, 200, 'project page custom introduction');
      assert.ok(page.text.includes(text), 'Custom introduction did not update immediately.');
      await request(baseUrl, '/api/projects/settings', {
        method: 'PUT', cookie: owner.cookie, csrf: owner.csrf, json: { lang, ...original.data[lang] },
      });
    }
  });

  await check('project read failures preserve visibility decisions and do not break home articles', async () => {
    await runWrangler(['d1', 'execute', 'ember-db', '--local', '--persist-to', stateDirectory,
      '--command', 'ALTER TABLE projects RENAME TO unavailable_projects'], 'Simulate a project table failure', { cwd: runtimeDirectory });
    try {
      for (const prefix of ['', '/en']) {
        const page = await request(baseUrl, `${prefix}/projects/`);
        expectStatus(page, 503, 'unavailable project catalog');
        assert.ok(!page.text.includes('https://github.com/Ember1414/ember_space'), 'A failed project read must not revive potentially hidden repositories.');
        const home = await request(baseUrl, `${prefix}/`);
        expectStatus(home, 200, 'home article section survives a project failure');
      }
    } finally {
      await runWrangler(['d1', 'execute', 'ember-db', '--local', '--persist-to', stateDirectory,
        '--command', 'ALTER TABLE unavailable_projects RENAME TO projects'], 'Restore project table', { cwd: runtimeDirectory });
    }
  });

  await check('GitHub snapshots update the catalog, details and homepage with owner-only sync controls', async () => {
    const index = await request(baseUrl, '/projects/');
    expectStatus(index, 200, 'project catalog using D1 snapshot');
    assert.ok(index.text.includes(fixture.snapshotRepoName), 'D1 repository snapshot did not replace the bundled catalog.');
    const detail = await request(baseUrl, '/projects/st7789-portable-driver/');
    expectStatus(detail, 200, 'project detail using D1 snapshot');
    assert.ok(detail.text.includes('777 stars'), 'Project detail has stale repository metadata.');
    const home = await request(baseUrl, '/');
    assert.ok(/class="project-stars"[\s\S]{0,1000}777/.test(home.text), 'Homepage and project catalog must use the same snapshot.');
    expectStatus(await request(baseUrl, '/api/projects/sync', { cookie: editor.cookie }), 403, 'editor sync status');
    expectStatus(await request(baseUrl, '/api/projects/sync', { method: 'POST', cookie: editor.cookie, csrf: editor.csrf }), 403, 'editor sync trigger');
    expectStatus(await request(baseUrl, '/api/projects/sync', { method: 'POST', cookie: owner.cookie }), 403, 'sync CSRF guard');
    const status = await request(baseUrl, '/api/projects/sync', { cookie: owner.cookie });
    expectStatus(status, 200, 'owner sync status');
    assert.ok(status.data.status.repositoriesSyncedAt, 'Sync status lost the snapshot time.');
    expectStatus(await request(baseUrl, '/api/projects/sync', { method: 'POST', cookie: owner.cookie, csrf: owner.csrf }), 429, 'recent sync cooldown');
    expectStatus(await request(baseUrl, '/api/internal/github-sync', {method:'POST'}), 401, 'anonymous machine sync rejected');
    expectStatus(await request(baseUrl, '/api/internal/github-sync', {method:'POST',cookie:owner.cookie,csrf:owner.csrf}), 401, 'owner session is not a machine credential');
    expectStatus(await request(baseUrl, '/api/internal/github-sync', {method:'POST',headers:{'x-ember-sync-token':fixture.syncSecret}}), 429, 'authenticated machine sync respects cooldown');
    expectStatus(await request(baseUrl, '/api/health', { cookie: editor.cookie }), 403, 'editor runtime health');
    const health = await request(baseUrl, '/api/health', { cookie: owner.cookie });
    expectStatus(health, 200, 'owner runtime health');
    assert.equal(health.data.imageStorage, 'KV');
    assert.equal(health.data.ok, true);
  });

  await check('project cover uploads are owner-only and stored images remain readable', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jU1sAAAAASUVORK5CYII=', 'base64');
    const upload = () => {
      const form = new FormData();
      form.append('file', new File([png], 'cover.png', { type: 'image/png' }));
      return form;
    };
    expectStatus(await request(baseUrl, '/api/projects/cover', { method: 'POST', cookie: editor.cookie, csrf: editor.csrf, body: upload() }), 403, 'editor cover upload');
    const saved = await request(baseUrl, '/api/projects/cover', { method: 'POST', cookie: owner.cookie, csrf: owner.csrf, body: upload() });
    expectStatus(saved, 201, 'owner cover upload');
    const image = await request(baseUrl, saved.data.url);
    expectStatus(image, 200, 'uploaded cover read');
    assert.ok(image.response.headers.get('content-type').includes('image/png'));
    const catalog = await request(baseUrl, '/api/projects', { cookie: owner.cookie });
    const project = catalog.data.projects.find((item) => item.slug === 'st7789-portable-driver');
    const attached = await request(baseUrl, `/api/projects/${project.id}`, { method: 'PATCH', cookie: owner.cookie, csrf: owner.csrf,
      json: { expectedVersion: project.version, cover: saved.data.url, coverAlt: 'Smoke cover' } });
    expectStatus(attached, 200, 'attach project cover');
    expectStatus(await request(baseUrl, `/api/images/${saved.data.key}`, { method: 'DELETE', cookie: editor.cookie, csrf: editor.csrf }), 409, 'editor cannot delete a referenced project cover');
    const restored = await request(baseUrl, `/api/projects/${project.id}`, { method: 'PATCH', cookie: owner.cookie, csrf: owner.csrf,
      json: { expectedVersion: attached.data.project.version, cover: project.cover, coverAlt: project.coverAlt } });
    expectStatus(restored, 200, 'restore project cover');
    const invalid = new FormData();
    invalid.append('file', new File(['<svg>not a supported upload</svg>'], 'fake.png', { type: 'image/png' }));
    expectStatus(await request(baseUrl, '/api/projects/cover', { method: 'POST', cookie: owner.cookie, csrf: owner.csrf, body: invalid }), 415, 'invalid cover format');
    expectStatus(await request(baseUrl, `/api/images/${saved.data.key}`, { method: 'DELETE', cookie: owner.cookie, csrf: owner.csrf }), 200, 'temporary cover cleanup');
  });

  await check('synced repositories can be curated once per language without changing GitHub data', async () => {
    const catalog = await request(baseUrl, '/api/projects', { cookie: owner.cookie });
    expectStatus(catalog, 200, 'owner repository management catalog');
    const option = catalog.data.repositories.find((entry) => entry.repository.name === fixture.snapshotRepoName);
    assert.ok(option, 'Synced repository is missing from the admin catalog.');
    assert.deepEqual(option.projectIds, {});
    const existing = catalog.data.repositories.find((entry) => entry.repository.name === 'ember_space');
    assert.equal(existing.projectIds.zh, 'project-ember-space', 'Imported project must open its existing record.');
    const draft = { ...option.drafts.zh, slug: `${fixture.projectSlug}-repository`, summary: 'Owner-curated repository introduction' };
    expectStatus(await request(baseUrl, '/api/projects', { method: 'POST', cookie: editor.cookie, csrf: editor.csrf, json: draft }), 403, 'editor cannot curate a repository');
    expectStatus(await request(baseUrl, '/api/projects', { method: 'POST', cookie: owner.cookie, json: draft }), 403, 'repository creation CSRF guard');
    const outcomes = await Promise.all([
      request(baseUrl, '/api/projects', { method: 'POST', cookie: owner.cookie, csrf: owner.csrf, json: draft }),
      request(baseUrl, '/api/projects', { method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
        json: { ...draft, slug: `${fixture.projectSlug}-duplicate`, repoUrl: draft.repoUrl.toUpperCase() + '.git/' } }),
    ]);
    assert.deepEqual(outcomes.map((outcome) => outcome.response.status).sort(), [201, 409]);
    const saved = outcomes.find((outcome) => outcome.response.status === 201).data.project;
    const conflict = outcomes.find((outcome) => outcome.response.status === 409);
    assert.equal(conflict.data.projectId, saved.id, 'Concurrent creation must point to the existing record.');
    const updated = await request(baseUrl, '/api/projects', { cookie: owner.cookie });
    const managed = updated.data.repositories.find((entry) => entry.repository.name === fixture.snapshotRepoName);
    assert.equal(managed.projectIds.zh, saved.id);
    assert.equal(managed.repository.description, 'Runtime snapshot smoke fixture', 'Curating must preserve the original GitHub snapshot.');
    const page = await request(baseUrl, '/projects/');
    assert.ok(page.text.includes('Owner-curated repository introduction'), 'Curated summary must appear immediately.');
    assert.equal(page.text.split('>Runtime snapshot smoke fixture<').length, 1, 'The repository must not also appear as an automatic card.');
    const english = await request(baseUrl, '/api/projects', { method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      json: { ...managed.drafts.en, slug: `${fixture.projectSlug}-repository`, visible: false } });
    expectStatus(english, 201, 'same repository in a second language');
    const moveConflict = await request(baseUrl, `/api/projects/${english.data.project.id}`, { method: 'PATCH', cookie: owner.cookie, csrf: owner.csrf,
      json: { lang: 'zh', expectedVersion: 1 } });
    expectStatus(moveConflict, 409, 'changing language cannot create a duplicate association');
    assert.equal(moveConflict.data.projectId, saved.id);
    expectStatus(await request(baseUrl, `/api/projects/${saved.id}`, { method: 'DELETE', cookie: owner.cookie, csrf: owner.csrf,
      json: { expectedVersion: saved.version } }), 200, 'hide curated repository');
    const hidden = await request(baseUrl, '/api/projects', { cookie: owner.cookie });
    assert.equal(hidden.data.repositories.find((entry) => entry.repository.name === fixture.snapshotRepoName).projectIds.zh, saved.id);
    for (const path of ['/projects/', '/en/projects/']) {
      const publicPage = await request(baseUrl, path);
      assert.ok(!publicPage.text.toLowerCase().includes(draft.repoUrl.toLowerCase()), 'Hidden curated repository revived as an automatic card.');
    }
  });

  await check('editor cannot use owner-only member or invitation APIs', async () => {
    const members = await request(baseUrl, '/api/members', { cookie: editor.cookie });
    expectStatus(members, 403, 'editor member listing');

    const invite = await request(baseUrl, '/api/invites', {
      method: 'POST',
      cookie: editor.cookie,
      csrf: editor.csrf,
      json: { email: fixture.unauthorizedInviteEmail, expiresIn: 3600 },
    });
    expectStatus(invite, 403, 'editor invitation creation');
  });

  await check('avatar replacement removes unused objects and the gallery reports protected references', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jU1sAAAAASUVORK5CYII=', 'base64');
    const avatar = async () => {
      const form = new FormData(); form.append('file', new File([png], 'avatar.png', { type: 'image/png' }));
      const result = await request(baseUrl, '/api/avatar', { method: 'POST', cookie: editor.cookie, csrf: editor.csrf, body: form });
      expectStatus(result, 201, 'avatar upload'); return result.data.url;
    };
    const oldUrl = await avatar();
    const currentUrl = await avatar();
    const images = await request(baseUrl, '/api/images', { cookie: editor.cookie });
    expectStatus(images, 200, 'paginated gallery');
    assert.equal(images.data.cursor, null);
    assert.ok(!images.data.images.some((image) => `/images/${image.key}` === oldUrl), 'Unused old avatar remains in storage.');
    assert.equal(images.data.images.find((image) => `/images/${image.key}` === currentUrl)?.referenced, true);
    expectStatus(await request(baseUrl, '/api/search/rebuild', { method: 'POST', cookie: editor.cookie, csrf: editor.csrf }), 403, 'editor cannot rebuild index');
    expectStatus(await request(baseUrl, '/api/search/rebuild', { method: 'POST', cookie: owner.cookie }), 403, 'index rebuild CSRF protection');
    expectStatus(await request(baseUrl, '/api/search/rebuild', { method: 'POST', cookie: owner.cookie, csrf: owner.csrf }), 200, 'owner queues index rebuild');
  });

  await check('editors manage rich links and visibility filters update both languages immediately', async () => {
    const unauthenticated = await request(baseUrl, '/api/links');
    expectStatus(unauthenticated, 401, 'unauthenticated link listing');
    const created = await request(baseUrl, '/api/links', {
      method: 'POST', cookie: editor.cookie, csrf: editor.csrf,
      json: { title: fixture.linkTitle, url: 'https://example.test/docs', description: 'Smoke resource description',
        category: 'resource', iconUrl: '/favicon.svg', linkType: 'resource', tags: ['SmokeDocs'],
        featured: true, sortOrder: 0, visible: true, status: 'active' },
    });
    expectStatus(created, 201, 'editor rich link creation');
    const id = created.data.id;
    for (const base of ['', '/en']) {
      const page = await request(baseUrl, `${base}/links/?tag=SmokeDocs&type=resource&featured=1`);
      expectStatus(page, 200, 'filtered rich link page');
      assert.ok(page.text.includes(fixture.linkTitle), 'Visible link missing from filtered page.');
      assert.ok(page.text.includes('link-list--resource'), 'Resources must use the compact layout.');
      const unmatched = await request(baseUrl, `${base}/links/?tag=UnmatchedSmokeTag`);
      assert.ok(!unmatched.text.includes(fixture.linkTitle), 'Tag filter returned an unrelated link.');
    }
    const noCsrf = await request(baseUrl, `/api/links/${id}`, { method: 'PATCH', cookie: editor.cookie, json: { visible: false } });
    expectStatus(noCsrf, 403, 'link mutation CSRF protection');
    const hidden = await request(baseUrl, `/api/links/${id}`, {
      method: 'PATCH', cookie: editor.cookie, csrf: editor.csrf, json: { visible: false },
    });
    expectStatus(hidden, 200, 'editor link hide');
    assert.deepEqual(hidden.data.link.tags, ['SmokeDocs'], 'Partial updates must preserve existing metadata.');
    const publicPage = await request(baseUrl, '/links/');
    assert.ok(!publicPage.text.includes(fixture.linkTitle), 'Hidden link leaked to the public page.');
    const archived = await request(baseUrl, `/api/links/${id}`, {
      method: 'PATCH', cookie: owner.cookie, csrf: owner.csrf, json: { visible: true, status: 'archived' },
    });
    expectStatus(archived, 200, 'owner link archive');
    const archivedPage = await request(baseUrl, '/en/links/');
    assert.ok(!archivedPage.text.includes(fixture.linkTitle), 'Archived link leaked to the public page.');
    const removed = await request(baseUrl, `/api/links/${id}`, { method: 'DELETE', cookie: editor.cookie, csrf: editor.csrf });
    expectStatus(removed, 200, 'editor link deletion');
  });

  await check('the gallery shows recent uploads first and uses stable pagination after deletion', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jU1sAAAAASUVORK5CYII=', 'base64');
    const keys = [];
    for (let index = 0; index < 26; index++) {
      const body = new FormData(); body.append('file', new File([png], 'gallery.png', { type: 'image/png' }));
      const saved = await request(baseUrl, '/api/images', { method: 'POST', cookie: editor.cookie, csrf: editor.csrf, body });
      expectStatus(saved, 201, 'gallery upload'); keys.push(saved.data.key);
    }
    const first = await request(baseUrl, '/api/images', { cookie: owner.cookie });
    expectStatus(first, 200, 'gallery first page');
    assert.equal(first.data.images.length, 24);
    assert.equal(first.data.images[0].key, keys.at(-1), 'Latest upload must appear on page one.');
    assert.ok(first.data.cursor);
    expectStatus(await request(baseUrl, `/api/images/${keys.at(-1)}`, { method: 'DELETE', cookie: editor.cookie, csrf: editor.csrf }), 200, 'delete first-page image');
    const second = await request(baseUrl, `/api/images?cursor=${encodeURIComponent(first.data.cursor)}`, { cookie: owner.cookie });
    expectStatus(second, 200, 'gallery second page after deletion');
    const combined = [...first.data.images, ...second.data.images].map((image) => image.key);
    assert.equal(new Set(combined).size, combined.length, 'Gallery pagination repeated an object.');
    assert.equal(keys.filter((key) => combined.includes(key)).length, 26, 'Deleting on the first page skipped an unseen image.');
    expectStatus(await request(baseUrl, '/api/images?cursor=invalid', { cookie: owner.cookie }), 400, 'invalid gallery cursor');
    for (const key of keys.slice(0, -1)) expectStatus(await request(baseUrl, `/api/images/${key}`, { method: 'DELETE', cookie: editor.cookie, csrf: editor.csrf }), 200, 'gallery fixture cleanup');
  });

  await check('post API rejects non-canonical publication timestamps', async () => {
    const result = await request(baseUrl, '/api/posts', {
      method: 'POST',
      cookie: owner.cookie,
      csrf: owner.csrf,
      json: {
        ...postInput({
          slug: `invalid-date-${fixture.runId}`,
          title: `Invalid date ${fixture.runId}`,
          body: '# Invalid publication date',
        }),
        pubDate: '2026-09-11T00:00:00.000Z',
      },
    });
    expectStatus(result, 400, 'timestamp publication date');
  });

  await check('owner and editor can create their own drafts', async () => {
    const ownerPost = await request(baseUrl, '/api/posts', {
      method: 'POST',
      cookie: owner.cookie,
      csrf: owner.csrf,
      json: postInput({
        slug: fixture.ownerPostSlug,
        title: fixture.ownerPostTitle,
        body: '# Owner-only draft',
      }),
    });
    expectStatus(ownerPost, 201, 'owner draft creation');
    assert.equal(ownerPost.data?.post?.updatedDate, null, 'New owner draft must not have an update timestamp.');
    assert.equal(ownerPost.data?.post?.version, 1, 'A new owner draft must start at version 1.');
    state.ownerPostId = ownerPost.data.id;
    state.ownerPostVersion = ownerPost.data.post.version;

    const editorPost = await request(baseUrl, '/api/posts', {
      method: 'POST',
      cookie: editor.cookie,
      csrf: editor.csrf,
      json: postInput({
        slug: fixture.editorPostSlug,
        title: fixture.editorPostTitle,
        body: `# ${fixture.bodyMarker}\n\nPublished from the smoke suite.`,
      }),
    });
    expectStatus(editorPost, 201, 'editor draft creation');
    assert.equal(editorPost.data?.post?.updatedDate, null, 'New editor draft must not have an update timestamp.');
    assert.equal(editorPost.data?.post?.version, 1, 'A new editor draft must start at version 1.');
    state.editorPostId = editorPost.data.id;
    state.editorPostVersion = editorPost.data.post.version;

    const storedDraft = await request(baseUrl, `/api/posts/${state.editorPostId}`, { cookie: editor.cookie });
    expectStatus(storedDraft, 200, 'new editor draft read-back');
    assert.equal(storedDraft.data?.post?.updatedDate, null, 'Stored new draft must not have an update timestamp.');
    assert.equal(storedDraft.data?.post?.version, state.editorPostVersion);
  });

  await check('draft stays absent from every public content surface', async () => {
    const detail = await request(baseUrl, `/posts/${fixture.editorPostSlug}/?smoke=${fixture.runId}`);
    expectStatus(detail, 404, 'draft public detail');

    const homepage = await request(baseUrl, `/?smoke=${fixture.runId}`);
    expectStatus(homepage, 200, 'draft homepage');
    assert.ok(!homepage.text.includes(fixture.editorPostTitle), 'Draft leaked onto the homepage.');

    const postIndex = await request(baseUrl, `/posts/?smoke=${fixture.runId}`);
    expectStatus(postIndex, 200, 'draft post index');
    assert.ok(!postIndex.text.includes(fixture.editorPostTitle), 'Draft leaked onto the post index.');

    const tagPage = await request(baseUrl, `/tags/smoke-test/?smoke=${fixture.runId}`);
    expectStatus(tagPage, 200, 'draft tag page');
    assert.ok(!tagPage.text.includes(fixture.editorPostTitle), 'Draft leaked onto the tag page.');

    const rss = await request(baseUrl, `/rss.xml?smoke=${fixture.runId}`);
    expectStatus(rss, 200, 'draft RSS');
    assert.ok(!rss.text.includes(fixture.editorPostSlug), 'Draft leaked into RSS.');

    const sitemap = await request(baseUrl, `/sitemap-posts.xml?smoke=${fixture.runId}`);
    expectStatus(sitemap, 200, 'draft sitemap');
    assert.ok(!sitemap.text.includes(fixture.editorPostSlug), 'Draft leaked into the sitemap.');
  });

  await check('editor permission boundaries protect other posts, archive, and foreign deletion', async () => {
    const editOwnerPost = await request(baseUrl, `/api/posts/${state.ownerPostId}`, {
      method: 'PATCH',
      cookie: editor.cookie,
      csrf: editor.csrf,
      json: { title: `Unauthorized ${fixture.runId}`, expectedVersion: state.ownerPostVersion },
    });
    expectStatus(editOwnerPost, 403, 'editing owner post');

    const archiveOwnPost = await request(baseUrl, `/api/posts/${state.editorPostId}`, {
      method: 'PATCH',
      cookie: editor.cookie,
      csrf: editor.csrf,
      json: { status: 'archived', expectedVersion: state.editorPostVersion },
    });
    expectStatus(archiveOwnPost, 403, 'editor archive');

    const deleteOwnerPost = await request(baseUrl, `/api/posts/${state.ownerPostId}`, {
      method: 'DELETE',
      cookie: editor.cookie,
      csrf: editor.csrf,
    });
    expectStatus(deleteOwnerPost, 403, 'editor deleting owner post');
  });

  await check('editor can delete their own post', async () => {
    const tempSlug = `editor-temp-${fixture.runId}`;
    const tempPost = await request(baseUrl, '/api/posts', {
      method: 'POST',
      cookie: editor.cookie,
      csrf: editor.csrf,
      json: postInput({
        slug: tempSlug,
        title: `Editor temp ${fixture.runId}`,
        body: '# Temporary editor post',
      }),
    });
    expectStatus(tempPost, 201, 'editor temp draft creation');

    const postPath = `/api/posts/${tempPost.data.id}`;
    const share = await request(baseUrl, `${postPath}/preview`, { method: 'POST', cookie: editor.cookie, csrf: editor.csrf });
    expectStatus(share, 200, 'create draft preview');
    const preview = await request(baseUrl, share.data.path);
    expectStatus(preview, 200, 'anonymous valid draft preview');
    assert.ok(preview.text.includes('Temporary editor post'));
    assert.ok(!preview.text.includes('giscus.app/client.js'), 'Preview must not load comments.');
    assert.match(preview.response.headers.get('cache-control'), /no-store/);
    assert.match(preview.response.headers.get('x-robots-tag'), /noindex/);
    assert.equal(preview.response.headers.get('referrer-policy'), 'no-referrer');

    const scheduled = await request(baseUrl, postPath, { method: 'PATCH', cookie: editor.cookie, csrf: editor.csrf,
      json: { title: `Scheduled ${fixture.runId}`, publishAt: new Date(Date.now() + 86400000).toISOString(), expectedVersion: 1 } });
    expectStatus(scheduled, 200, 'schedule future draft');
    const versions = await request(baseUrl, `${postPath}/revisions`, { cookie: editor.cookie });
    expectStatus(versions, 200, 'list revision history');
    assert.equal(versions.data.revisions.length, 1);
    const old = await request(baseUrl, `${postPath}/revisions?version=1`, { cookie: editor.cookie });
    expectStatus(old, 200, 'read historical content');
    assert.equal(old.data.revision.body, '# Temporary editor post');
    const recovered = await request(baseUrl, `${postPath}/revisions`, { method: 'POST', cookie: editor.cookie, csrf: editor.csrf,
      json: { revisionVersion: 1, expectedVersion: 2 } });
    expectStatus(recovered, 200, 'restore historical content');
    assert.equal(recovered.data.post.title, tempPost.data.post.title);
    assert.equal(recovered.data.post.status, 'draft');
    assert.equal(recovered.data.post.publishAt, scheduled.data.post.publishAt);
    const staleRestore = await request(baseUrl, `${postPath}/revisions`, { method: 'POST', cookie: editor.cookie, csrf: editor.csrf,
      json: { revisionVersion: 1, expectedVersion: 2 } });
    expectStatus(staleRestore, 409, 'reject stale revision restore');

    const deleted = await request(baseUrl, `/api/posts/${tempPost.data.id}`, {
      method: 'DELETE',
      cookie: editor.cookie,
      csrf: editor.csrf,
      json: { expectedVersion: 3 },
    });
    expectStatus(deleted, 200, 'editor deleting own post');

    const gone = await request(baseUrl, `/api/posts/${tempPost.data.id}`, { cookie: editor.cookie });
    expectStatus(gone, 404, 'deleted own post lookup');
    expectStatus(await request(baseUrl, share.data.path), 404, 'trash revokes preview link');
    const trash = await request(baseUrl, '/api/posts?trash=true', { cookie: editor.cookie });
    expectStatus(trash, 200, 'list own trash');
    assert.ok(trash.data.posts.some((post) => post.id === tempPost.data.id));
    const restored = await request(baseUrl, postPath, { method: 'PATCH', cookie: editor.cookie, csrf: editor.csrf,
      json: { action: 'restore', expectedVersion: 4 } });
    expectStatus(restored, 200, 'restore own trash');
    const readBack = await request(baseUrl, postPath, { cookie: editor.cookie });
    assert.equal(readBack.data.post.status, 'draft');
    assert.equal(readBack.data.post.publishAt, null);
    expectStatus(await request(baseUrl, share.data.path), 404, 'restoring article cannot revive preview');
    const revoke = await request(baseUrl, `${postPath}/preview`, { method: 'POST', cookie: editor.cookie, csrf: editor.csrf });
    expectStatus(revoke, 200, 'create second preview');
    expectStatus(await request(baseUrl, `${postPath}/preview`, { method: 'DELETE', cookie: editor.cookie, csrf: editor.csrf }), 200, 'revoke previews');
    expectStatus(await request(baseUrl, revoke.data.path), 404, 'revoked link is unusable');
  });

  await check('post updates require a version and reject stale concurrent writes', async () => {
    const missingVersion = await request(baseUrl, `/api/posts/${state.editorPostId}`, {
      method: 'PATCH',
      cookie: editor.cookie,
      csrf: editor.csrf,
      json: { description: `Missing version ${fixture.runId}` },
    });
    expectStatus(missingVersion, 400, 'missing expected post version');

    const snapshotVersion = state.editorPostVersion;
    const winnerDescription = `Concurrent winner ${fixture.runId}`;
    const winner = await request(baseUrl, `/api/posts/${state.editorPostId}`, {
      method: 'PATCH',
      cookie: editor.cookie,
      csrf: editor.csrf,
      json: { description: winnerDescription, expectedVersion: snapshotVersion },
    });
    expectStatus(winner, 200, 'first concurrent post update');
    assert.equal(winner.data?.post?.version, snapshotVersion + 1);
    state.editorPostVersion = winner.data.post.version;

    const stale = await request(baseUrl, `/api/posts/${state.editorPostId}`, {
      method: 'PATCH',
      cookie: editor.cookie,
      csrf: editor.csrf,
      json: { description: `Stale loser ${fixture.runId}`, expectedVersion: snapshotVersion },
    });
    expectStatus(stale, 409, 'stale concurrent post update');

    const stored = await request(baseUrl, `/api/posts/${state.editorPostId}`, { cookie: editor.cookie });
    expectStatus(stored, 200, 'concurrent update read-back');
    assert.equal(stored.data?.post?.description, winnerDescription, 'A stale update overwrote the winning edit.');
    assert.equal(stored.data?.post?.version, state.editorPostVersion);
  });

  await check('editor publishes own post and public surfaces update immediately', async () => {
    const published = await request(baseUrl, `/api/posts/${state.editorPostId}`, {
      method: 'PATCH',
      cookie: editor.cookie,
      csrf: editor.csrf,
      json: { status: 'published', expectedVersion: state.editorPostVersion },
    });
    expectStatus(published, 200, 'editor publish');
    assert.equal(published.data?.post?.status, 'published');
    assert.equal(published.data?.post?.version, state.editorPostVersion + 1);
    state.editorPostVersion = published.data.post.version;
    const firstUpdatedDate = published.data?.post?.updatedDate;
    assert.equal(typeof firstUpdatedDate, 'string', 'First post update must return an ISO update timestamp.');
    assert.equal(new Date(firstUpdatedDate).toISOString(), firstUpdatedDate, 'First post update timestamp must be valid ISO.');
    assert.equal(published.data?.post?.updatedAt, firstUpdatedDate, 'PATCH timestamps must come from the same server time.');

    const savedPost = await request(baseUrl, `/api/posts/${state.editorPostId}`, { cookie: editor.cookie });
    expectStatus(savedPost, 200, 'published post read-back');
    assert.equal(savedPost.data?.post?.updatedDate, firstUpdatedDate, 'Stored update timestamp must match the PATCH response.');
    assert.equal(savedPost.data?.post?.updatedAt, firstUpdatedDate, 'Stored audit timestamp must match the PATCH response.');

    const detail = await request(baseUrl, `/posts/${fixture.editorPostSlug}/?smoke=${fixture.runId}`);
    expectStatus(detail, 200, 'published public detail');
    assert.ok(detail.text.includes(fixture.bodyMarker), 'Published body is absent from the public detail page.');
    assert.ok(detail.text.includes('application/ld+json') && detail.text.includes('"@type":"Article"'), 'Article structured data is missing.');
    assert.ok(detail.text.includes('/og-default.png'), 'Article fallback share image is missing.');

    const homepage = await request(baseUrl, `/?smoke=${fixture.runId}`);
    expectStatus(homepage, 200, 'published homepage');
    assert.ok(homepage.text.includes(fixture.editorPostTitle), 'Published title is absent from the homepage.');

    const postIndex = await request(baseUrl, `/posts/?smoke=${fixture.runId}`);
    expectStatus(postIndex, 200, 'published post index');
    assert.ok(postIndex.text.includes(fixture.editorPostTitle), 'Published title is absent from the post index.');

    const tagPage = await request(baseUrl, `/tags/smoke-test/?smoke=${fixture.runId}`);
    expectStatus(tagPage, 200, 'published tag page');
    assert.ok(tagPage.text.includes(fixture.editorPostTitle), 'Published title is absent from the tag page.');

    const rss = await request(baseUrl, `/rss.xml?smoke=${fixture.runId}`);
    expectStatus(rss, 200, 'published RSS');
    assert.ok(rss.text.includes(fixture.editorPostSlug), 'Published post is absent from RSS.');

    const sitemap = await request(baseUrl, `/sitemap-posts.xml?smoke=${fixture.runId}`);
    expectStatus(sitemap, 200, 'published sitemap');
    assert.ok(sitemap.text.includes(fixture.editorPostSlug), 'Published post is absent from the sitemap.');
  });

  await check('maintenance Cron publishes due drafts and builds the independent FTS index', async () => {
    const scheduled = await request(baseUrl, `/api/posts/${state.ownerPostId}`, { method: 'PATCH', cookie: owner.cookie, csrf: owner.csrf,
      json: { publishAt: new Date(Date.now() + 2000).toISOString(), expectedVersion: state.ownerPostVersion } });
    expectStatus(scheduled, 200, 'prepare Cron publication');
    await new Promise((resolveWait) => setTimeout(resolveWait, 2200));
    const tick = await request(maintenanceUrl, `/__scheduled?cron=${encodeURIComponent('* * * * *')}`);
    expectStatus(tick, 200, 'maintenance scheduled event');
    const published = await request(baseUrl, `/api/posts/${state.ownerPostId}`, { cookie: owner.cookie });
    assert.equal(published.data.post.status, 'published');
    assert.equal(published.data.post.publishAt, null);
    const indexed = await runWrangler(['d1', 'execute', 'ember-search', '--local', '--persist-to', stateDirectory, '--json', '--command',
      `SELECT count(*) AS total FROM search_documents WHERE id = ${sqlString(state.editorPostId)}`], 'Check FTS index', { cwd: runtimeDirectory });
    assert.equal(JSON.parse(indexed)[0].results[0].total, 1, 'Cron did not write the search index.');
    const results = await request(baseUrl, `/api/search/posts?q=${encodeURIComponent(fixture.bodyMarker)}&lang=zh`);
    expectStatus(results, 200, 'indexed search');
    assert.ok(results.data.results.some((result) => result.url.includes(fixture.editorPostSlug)));
  });

  await check('owner withdraws another author post and public surfaces update immediately', async () => {
    const archived = await request(baseUrl, `/api/posts/${state.editorPostId}`, {
      method: 'PATCH',
      cookie: owner.cookie,
      csrf: owner.csrf,
      json: { status: 'archived', expectedVersion: state.editorPostVersion },
    });
    expectStatus(archived, 200, 'owner archive');
    assert.equal(archived.data?.post?.status, 'archived');
    assert.equal(archived.data?.post?.version, state.editorPostVersion + 1);
    state.editorPostVersion = archived.data.post.version;

    const editorRepublish = await request(baseUrl, `/api/posts/${state.editorPostId}`, {
      method: 'PATCH',
      cookie: editor.cookie,
      csrf: editor.csrf,
      json: { status: 'published', expectedVersion: state.editorPostVersion },
    });
    expectStatus(editorRepublish, 403, 'editor republish after owner archive');

    const detail = await request(baseUrl, `/posts/${fixture.editorPostSlug}/?smoke=${fixture.runId}`);
    expectStatus(detail, 404, 'archived public detail');

    const homepage = await request(baseUrl, `/?smoke=${fixture.runId}`);
    expectStatus(homepage, 200, 'archived homepage');
    assert.ok(!homepage.text.includes(fixture.editorPostTitle), 'Archived post remains on the homepage.');

    const postIndex = await request(baseUrl, `/posts/?smoke=${fixture.runId}`);
    expectStatus(postIndex, 200, 'archived post index');
    assert.ok(!postIndex.text.includes(fixture.editorPostTitle), 'Archived post remains on the post index.');

    const tagPage = await request(baseUrl, `/tags/smoke-test/?smoke=${fixture.runId}`);
    expectStatus(tagPage, 200, 'archived tag page');
    assert.ok(!tagPage.text.includes(fixture.editorPostTitle), 'Archived post remains on the tag page.');

    const rss = await request(baseUrl, `/rss.xml?smoke=${fixture.runId}`);
    expectStatus(rss, 200, 'archived RSS');
    assert.ok(!rss.text.includes(fixture.editorPostSlug), 'Archived post remains in RSS.');

    const sitemap = await request(baseUrl, `/sitemap-posts.xml?smoke=${fixture.runId}`);
    expectStatus(sitemap, 200, 'archived sitemap');
    assert.ok(!sitemap.text.includes(fixture.editorPostSlug), 'Archived post remains in the sitemap.');
    const search = await request(baseUrl, `/api/search/posts?q=${encodeURIComponent(fixture.bodyMarker)}&lang=zh`);
    assert.equal(search.data.results.length, 0, 'Stale search index leaked a withdrawn article.');
  });

  await check('owner deletes both posts', async () => {
    for (const postId of [state.editorPostId, state.ownerPostId]) {
      const before = await request(baseUrl, `/api/posts/${postId}`, { cookie: owner.cookie });
      const deleted = await request(baseUrl, `/api/posts/${postId}`, {
        method: 'DELETE',
        cookie: owner.cookie,
        csrf: owner.csrf,
        json: { expectedVersion: before.data.post.version },
      });
      expectStatus(deleted, 200, `owner delete ${postId}`);
    }

    const missing = await request(baseUrl, `/api/posts/${state.editorPostId}`, { cookie: owner.cookie });
    expectStatus(missing, 404, 'deleted post lookup');
    const trash = await request(baseUrl, '/api/posts?trash=true', { cookie: owner.cookie });
    const health = await request(baseUrl, '/api/health', { cookie: owner.cookie });
    expectStatus(health, 200, 'health statistics with trashed articles');
    assert.equal(health.data.posts.trashed, trash.data.total);
    assert.equal(health.data.posts.published, trash.data.stats.published);
    assert.equal(health.data.posts.total, trash.data.stats.total + trash.data.total);
    const archivedPost = trash.data.posts.find((post) => post.id === state.editorPostId);
    expectStatus(await request(baseUrl, `/api/posts/${state.editorPostId}`, { method: 'PATCH', cookie: editor.cookie, csrf: editor.csrf,
      json: { action: 'restore', expectedVersion: archivedPost.version } }), 403, 'editor cannot restore owner-withdrawn trash');
    expectStatus(await request(baseUrl, `/api/posts/${state.editorPostId}`, { method: 'DELETE', cookie: editor.cookie, csrf: editor.csrf,
      json: { permanent: true, expectedVersion: archivedPost.version } }), 403, 'editor cannot purge article history');
    const stalePurge = await request(baseUrl, `/api/posts/${state.editorPostId}`, { method: 'DELETE', cookie: owner.cookie, csrf: owner.csrf,
      json: { permanent: true, expectedVersion: archivedPost.version - 1 } });
    expectStatus(stalePurge, 409, 'stale purge is rejected');
    expectStatus(await request(baseUrl, `/api/posts/${state.editorPostId}`, { method: 'DELETE', cookie: owner.cookie, csrf: owner.csrf,
      json: { permanent: true, expectedVersion: archivedPost.version } }), 200, 'owner purges trashed article and revisions');
  });

  await check('public article and tag pagination preserve totals, canonical URLs and older featured picks', async () => {
    const articles = [];
    for (let index = 0; index < 13; index++) {
      const created = await request(baseUrl, '/api/posts', { method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
        json: { ...postInput({ slug: `pagination-${fixture.runId}-${index}`, title: `Pagination ${fixture.runId} ${index}`, body: '# Pagination', status: 'published' }),
          pubDate: index === 0 ? '2020-01-01' : '2020-01-02', tags: ['smoke-pagination'], featured: index === 0 } });
      expectStatus(created, 201, 'pagination fixture'); articles.push(created.data.id);
    }
    const first = await request(baseUrl, '/posts/');
    assert.ok(first.text.includes(`Pagination ${fixture.runId} 0`), 'Old featured post disappeared from page one.');
    const second = await request(baseUrl, '/posts/?page=2');
    expectStatus(second, 200, 'second public page');
    assert.equal((second.text.match(/class="post-item"/g) || []).length, 1);
    assert.ok(second.text.includes('/posts/?page=2'), 'Pagination canonical URL lost page number.');
    const topic = await request(baseUrl, '/tags/smoke-pagination/?page=2');
    expectStatus(topic, 200, 'second topic page');
    assert.equal((topic.text.match(/class="post-item"/g) || []).length, 1);
    const home = await request(baseUrl, '/');
    assert.ok(home.text.includes(`Pagination ${fixture.runId} 0`), 'Limited home query lost old featured article.');
    for (const id of articles) {
      expectStatus(await request(baseUrl, `/api/posts/${id}`, { method: 'DELETE', cookie: owner.cookie, csrf: owner.csrf, json: { expectedVersion: 1 } }), 200, 'trash pagination fixture');
      expectStatus(await request(baseUrl, `/api/posts/${id}`, { method: 'DELETE', cookie: owner.cookie, csrf: owner.csrf, json: { expectedVersion: 2, permanent: true } }), 200, 'purge pagination fixture');
    }
  });

  await check('owner suspends and restores the editor without reviving an old session', async () => {
    const suspended = await request(baseUrl, `/api/members/${state.editorId}`, {
      method: 'PATCH',
      cookie: owner.cookie,
      csrf: owner.csrf,
      json: { status: 'suspended' },
    });
    expectStatus(suspended, 200, 'owner suspend editor');
    assert.equal(suspended.data?.member?.status, 'suspended');

    const suspendedSession = await request(baseUrl, '/api/auth/me', { cookie: editor.cookie });
    expectStatus(suspendedSession, 401, 'suspended editor session');

    const restored = await request(baseUrl, `/api/members/${state.editorId}`, {
      method: 'PATCH',
      cookie: owner.cookie,
      csrf: owner.csrf,
      json: { status: 'active' },
    });
    expectStatus(restored, 200, 'owner restore editor');
    assert.equal(restored.data?.member?.status, 'active');

    const oldSession = await request(baseUrl, '/api/auth/me', { cookie: editor.cookie });
    expectStatus(oldSession, 401, 'restored editor old session');

    const relogin = await request(baseUrl, '/api/auth/login', {
      method: 'POST',
      json: { username: fixture.editorEmail, password: fixture.editorPassword },
    });
    expectStatus(relogin, 200, 'restored editor login');
    editor = { cookie: cookieFrom(relogin.response), csrf: relogin.data.csrfToken };
  });

  await check('owner deletes the test editor and revokes its session', async () => {
    const deleted = await request(baseUrl, `/api/members/${state.editorId}`, {
      method: 'DELETE',
      cookie: owner.cookie,
      csrf: owner.csrf,
    });
    expectStatus(deleted, 200, 'owner delete editor');

    const staleSession = await request(baseUrl, '/api/auth/me', { cookie: editor.cookie });
    expectStatus(staleSession, 401, 'deleted editor session');
  });

  await check('owner logout revokes its session', async () => {
    const logout = await request(baseUrl, '/api/auth/logout', {
      method: 'POST',
      cookie: owner.cookie,
      csrf: owner.csrf,
    });
    expectStatus(logout, 200, 'owner logout');

    const staleSession = await request(baseUrl, '/api/auth/me', { cookie: owner.cookie });
    expectStatus(staleSession, 401, 'logged-out owner session');
  });

}

function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function cleanupDatabase(stateDirectory, runtimeDirectory, cleanupFile, fixture) {
  const sql = `PRAGMA foreign_keys = ON;
BEGIN TRANSACTION;
DELETE FROM sessions WHERE user_id IN (
  SELECT id FROM users WHERE email IN (${sqlString(fixture.ownerEmail)}, ${sqlString(fixture.editorEmail)})
);
DELETE FROM posts WHERE slug IN (${sqlString(fixture.editorPostSlug)}, ${sqlString(fixture.ownerPostSlug)}, ${sqlString(`editor-temp-${fixture.runId}`)});
DELETE FROM projects WHERE slug = ${sqlString(fixture.projectSlug)};
DELETE FROM projects WHERE slug IN (${sqlString(`${fixture.projectSlug}-repository`)}, ${sqlString(`${fixture.projectSlug}-duplicate`)});
DELETE FROM links WHERE title = ${sqlString(fixture.linkTitle)};
DELETE FROM invites
WHERE invited_email IN (${sqlString(fixture.editorEmail)}, ${sqlString(fixture.unauthorizedInviteEmail)})
   OR created_by IN (
     SELECT id FROM users WHERE email IN (${sqlString(fixture.ownerEmail)}, ${sqlString(fixture.editorEmail)})
   );
DELETE FROM users WHERE email IN (${sqlString(fixture.ownerEmail)}, ${sqlString(fixture.editorEmail)});
DELETE FROM login_attempts WHERE email IN (${sqlString(fixture.ownerEmail)}, ${sqlString(fixture.editorEmail)});
DELETE FROM settings WHERE key = 'setup_completed' AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'owner');
COMMIT;
`;
  await writeFile(cleanupFile, sql, { encoding: 'utf8', mode: 0o600 });
  await runWrangler([
    'd1',
    'execute',
    'ember-db',
    '--local',
    '--persist-to',
    stateDirectory,
    '--file',
    cleanupFile,
  ], 'Smoke database cleanup', { cwd: runtimeDirectory });
}

function assertTemporaryDirectory(pathname) {
  const resolvedPath = resolve(pathname);
  const temporaryRoot = resolve(tmpdir());
  assert.ok(resolvedPath.startsWith(`${temporaryRoot}${sep}`), 'Refusing to remove a path outside the OS temp directory.');
  assert.ok(basename(resolvedPath).startsWith(temporaryPrefix), 'Refusing to remove a non-smoke temporary directory.');
}

async function main() {
  const { port: requestedPort } = parseArguments(process.argv.slice(2));
  if (!existsSync(wranglerEntry)) {
    throw new Error('Wrangler is not installed. Run `npm install` first.');
  }
  if (!existsSync(workerEntry)) {
    throw new Error('dist-pages/_worker.js is missing. Run `npm run build` first.');
  }

  const runId = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const fixture = {
    runId,
    setupKey: randomSecret(24),
    sessionSecret: randomSecret(48),
    syncSecret: randomSecret(48),
    ownerEmail: `owner-${runId}@example.test`,
    ownerDisplayName: `Smoke Owner ${runId}`,
    ownerPassword: `Owner-${randomSecret(18)}!1a`,
    editorEmail: `editor-${runId}@example.test`,
    unauthorizedInviteEmail: `other-${runId}@example.test`,
    editorDisplayName: `Smoke Editor ${runId}`,
    editorPassword: `Editor-${randomSecret(18)}!1a`,
    projectSlug: `smoke-project-${runId}`,
    projectName: `Smoke Project ${runId}`,
    snapshotRepoName: `snapshot-${runId}`,
    linkTitle: `Smoke Link ${runId}`,
    editorPostSlug: `smoke-${runId}-editor-post`,
    editorPostTitle: `Smoke published post ${runId}`,
    ownerPostSlug: `smoke-${runId}-owner-post`,
    ownerPostTitle: `Smoke owner draft ${runId}`,
    bodyMarker: `smoke-body-${runId}`,
  };
  fixture.ownerSetup = {
    setupKey: fixture.setupKey,
    username: fixture.ownerEmail,
    displayName: fixture.ownerDisplayName,
    password: fixture.ownerPassword,
  };

  const temporaryDirectory = await mkdtemp(join(tmpdir(), temporaryPrefix));
  assertTemporaryDirectory(temporaryDirectory);
  const stateDirectory = join(temporaryDirectory, '.wrangler', 'state');
  const envFile = join(temporaryDirectory, '.dev.vars');
  const cleanupFile = join(temporaryDirectory, 'cleanup.sql');
  await mkdir(stateDirectory, { recursive: true });
  await copyFile(join(projectRoot, 'wrangler.toml'), join(temporaryDirectory, 'wrangler.toml'));
  await cp(join(projectRoot, 'migrations'), join(temporaryDirectory, 'migrations'), { recursive: true });
  await cp(join(projectRoot, 'search-migrations'), join(temporaryDirectory, 'search-migrations'), { recursive: true });
  await writeFile(
    envFile,
    `INITIAL_SETUP_KEY=${fixture.setupKey}\nSESSION_SECRET=${fixture.sessionSecret}\nGITHUB_SYNC_SECRET=${fixture.syncSecret}\nENVIRONMENT=production\n`,
    { encoding: 'utf8', mode: 0o600 },
  );

  let pagesServer;
  let maintenanceServer;
  let databaseReady = false;
  let failure;
  const cleanupFailures = [];
  try {
    console.log(`[smoke] run ${runId}`);
    console.log('[smoke] applying migrations to isolated local D1 state');
    await runWrangler([
      'd1',
      'migrations',
      'apply',
      'ember-db',
      '--local',
      '--persist-to',
      stateDirectory,
    ], 'Local D1 migrations', { cwd: temporaryDirectory });
    databaseReady = true;
    await runWrangler(['d1', 'migrations', 'apply', 'ember-search', '--local', '--persist-to', stateDirectory], 'Local search migrations', { cwd: temporaryDirectory });

    const snapshotTime = new Date().toISOString();
    const repositories = JSON.parse(await readFile(join(projectRoot, 'src/data/github-repos.json'), 'utf8'));
    const primaryRepo = repositories.find((repo) => repo.name === 'ST7789-Portable-Driver');
    primaryRepo.stargazers_count = 777;
    repositories.push({ name: fixture.snapshotRepoName, description: 'Runtime snapshot smoke fixture', language: 'TypeScript',
      stargazers_count: 0, html_url: `https://github.com/Ember1414/${fixture.snapshotRepoName}`, homepage: null, fork: false, pushed_at: snapshotTime });
    const snapshotSql = `INSERT INTO external_snapshots (source, payload, updated_at) VALUES
      ('github:repositories', ${sqlString(JSON.stringify({ repositories, pages: [] }))}, ${sqlString(snapshotTime)});
      INSERT INTO maintenance_jobs (name, last_attempt_at, last_success_at) VALUES ('github-sync', ${sqlString(snapshotTime)}, ${sqlString(snapshotTime)});`;
    const snapshotFile = join(temporaryDirectory, 'snapshot.sql');
    await writeFile(snapshotFile, snapshotSql, { encoding: 'utf8', mode: 0o600 });
    await runWrangler(['d1', 'execute', 'ember-db', '--local', '--persist-to', stateDirectory, '--file', snapshotFile], 'Snapshot fixture', { cwd: temporaryDirectory });

    const port = await availablePort(requestedPort);
    let inspectorPort = await availablePort();
    while (inspectorPort === port) inspectorPort = await availablePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    pagesServer = startPagesServer({ port, inspectorPort, stateDirectory, runtimeDirectory: temporaryDirectory });
    await waitForServer(baseUrl, pagesServer);
    console.log(`[smoke] Pages ready at ${baseUrl}`);

    const maintenanceConfig = join(temporaryDirectory, 'maintenance.json');
    const maintenance = JSON.parse(await readFile(join(projectRoot, 'workers/wrangler.jsonc'), 'utf8'));
    maintenance.main = join(projectRoot, 'workers/maintenance.ts');
    for (const binding of maintenance.d1_databases) binding.migrations_dir = join(projectRoot, binding.binding === 'DB' ? 'migrations' : 'search-migrations');
    await writeFile(maintenanceConfig, JSON.stringify(maintenance), 'utf8');
    const maintenancePort = await availablePort();
    maintenanceServer = startPagesServer({ port: maintenancePort, inspectorPort: await availablePort(), stateDirectory, runtimeDirectory: temporaryDirectory, maintenanceConfig });
    const maintenanceUrl = `http://127.0.0.1:${maintenancePort}`;
    await waitForServer(maintenanceUrl, maintenanceServer);

    await runSmoke(baseUrl, fixture, maintenanceUrl, temporaryDirectory, stateDirectory);
    const exported = join(temporaryDirectory, 'restore-check.sql');
    await runWrangler(['d1', 'export', 'ember-db', '--local', '--output', exported], 'Export primary database', { cwd: temporaryDirectory });
    await runProcess(process.execPath, ['--input-type=module', '-e', `
      import { readFileSync } from 'node:fs';
      import { DatabaseSync } from 'node:sqlite';
      import assert from 'node:assert/strict';
      const restored = new DatabaseSync(':memory:');
      restored.exec('PRAGMA foreign_keys = OFF');
      restored.exec(readFileSync(process.argv[1], 'utf8'));
      assert.equal(restored.prepare('PRAGMA foreign_key_check').all().length, 0);
      assert.equal(restored.prepare("SELECT count(*) AS total FROM sqlite_master WHERE sql LIKE '%CREATE VIRTUAL TABLE%'").get().total, 0);
      assert.ok(restored.prepare('SELECT count(*) AS total FROM projects').get().total > 0);
      assert.ok(restored.prepare("SELECT count(*) AS total FROM sqlite_master WHERE name = 'posts_queue_search_update'").get().total === 1);
      restored.close();
    `, exported], 'Restore exported primary database', { cwd: temporaryDirectory });
    console.log('[smoke] ok - primary database exports and restores independently of FTS');
  } catch (error) {
    failure = error;
    if (pagesServer?.serverOutput()) {
      console.error(`[smoke] Wrangler log tail:\n${pagesServer.serverOutput()}`);
    }
    if (maintenanceServer?.serverOutput()) console.error(`[smoke] Maintenance log tail:\n${maintenanceServer.serverOutput()}`);
  } finally {
    try {
      await stopPagesServer(pagesServer);
      await stopPagesServer(maintenanceServer);
    } catch (error) {
      cleanupFailures.push(error);
    }
    if (databaseReady) {
      try {
        await cleanupDatabase(stateDirectory, temporaryDirectory, cleanupFile, fixture);
        console.log('[smoke] exact fixture cleanup completed');
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
    try {
      assertTemporaryDirectory(temporaryDirectory);
      await rm(temporaryDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  if (failure) {
    if (cleanupFailures.length) {
      console.error(`[smoke] cleanup also failed: ${cleanupFailures.map(String).join('; ')}`);
    }
    throw failure;
  }
  if (cleanupFailures.length) throw new AggregateError(cleanupFailures, 'Smoke cleanup failed.');
  console.log('[smoke] PASS - all Cloudflare Pages/D1 checks completed');
}

main().catch((error) => {
  console.error(`[smoke] FAIL - ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});
