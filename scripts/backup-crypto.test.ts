import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { transformBackup } from './backup-crypto.mjs';

const directories: string[] = [];
const secret = 'test-only-passphrase-with-at-least-32-characters';
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    expect(resolve(directory).startsWith(`${resolve(tmpdir())}${sep}ember-backup-test-`)).toBe(true);
    await rm(directory, { recursive: true, force: true });
  }
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'ember-backup-test-'));
  directories.push(directory);
  const input = join(directory, 'input.sql');
  const encrypted = join(directory, 'database.enc');
  const restored = join(directory, 'restored.sql');
  await writeFile(input, 'INSERT INTO posts VALUES ("private content 私人文章");');
  await transformBackup('encrypt', input, encrypted, secret);
  return { input, encrypted, restored };
}

it('restores an authenticated backup without exposing content in the encrypted file', async () => {
  const files = await fixture();
  expect((await readFile(files.encrypted)).includes(Buffer.from('private content'))).toBe(false);
  await transformBackup('decrypt', files.encrypted, files.restored, secret);
  expect(await readFile(files.restored, 'utf8')).toBe(await readFile(files.input, 'utf8'));
});

it('rejects tampering and incorrect keys without publishing partial plaintext', async () => {
  const files = await fixture();
  await expect(transformBackup('decrypt', files.encrypted, files.restored, `${secret}-wrong`)).rejects.toThrow();
  const bytes = await readFile(files.encrypted);
  bytes[40] ^= 0xff;
  await writeFile(files.encrypted, bytes);
  await expect(transformBackup('decrypt', files.encrypted, files.restored, secret)).rejects.toThrow();
  await expect(readFile(files.restored)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('preserves existing output files', async () => {
  const files = await fixture();
  await writeFile(files.restored, 'keep this file');
  await expect(transformBackup('decrypt', files.encrypted, files.restored, secret)).rejects.toThrow();
  expect(await readFile(files.restored, 'utf8')).toBe('keep this file');
});
