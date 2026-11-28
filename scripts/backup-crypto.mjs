import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, link, open, stat, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const MAGIC = Buffer.from('EMBERDB1');
const HEADER_BYTES = MAGIC.length + 16 + 12;
const TAG_BYTES = 16;

function key(passphrase, salt) {
  if (typeof passphrase !== 'string' || passphrase.length < 32) throw new Error('D1_BACKUP_PASSPHRASE must contain at least 32 characters.');
  return scryptSync(passphrase, salt, 32, { N: 32768, maxmem: 64 * 1024 * 1024 });
}

/** AES-GCM authenticates the header and ciphertext. Existing output files are never overwritten. */
export async function transformBackup(mode, input, output, passphrase) {
  const destination = resolve(output);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    if (mode === 'encrypt') {
      const salt = randomBytes(16);
      const nonce = randomBytes(12);
      const header = Buffer.concat([MAGIC, salt, nonce]);
      const cipher = createCipheriv('aes-256-gcm', key(passphrase, salt), nonce);
      cipher.setAAD(header);
      const writer = createWriteStream(temporary, { flags: 'wx', mode: 0o600 });
      writer.write(header);
      await pipeline(createReadStream(input), cipher, writer);
      await appendFile(temporary, cipher.getAuthTag());
    } else if (mode === 'decrypt') {
      const size = (await stat(input)).size;
      if (size < HEADER_BYTES + TAG_BYTES) throw new Error('Invalid encrypted backup.');
      const reader = await open(input, 'r');
      const header = Buffer.alloc(HEADER_BYTES);
      const tag = Buffer.alloc(TAG_BYTES);
      try {
        await reader.read(header, 0, HEADER_BYTES, 0);
        await reader.read(tag, 0, TAG_BYTES, size - TAG_BYTES);
      } finally { await reader.close(); }
      if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Unsupported backup format.');
      const decipher = createDecipheriv('aes-256-gcm', key(passphrase, header.subarray(8, 24)), header.subarray(24, 36));
      decipher.setAAD(header);
      decipher.setAuthTag(tag);
      const source = size === HEADER_BYTES + TAG_BYTES ? Readable.from([]) : createReadStream(input, { start: HEADER_BYTES, end: size - TAG_BYTES - 1 });
      await pipeline(source, decipher, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
    } else throw new Error('Mode must be encrypt or decrypt.');
    // link fails if the destination exists; only publish authenticated, complete output.
    await link(temporary, destination);
  } finally { await unlink(temporary).catch((error) => { if (error.code !== 'ENOENT') throw error; }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error('Usage: node scripts/backup-crypto.mjs <encrypt|decrypt> <input> <output>');
    process.exitCode = 1;
  } else {
    transformBackup(mode, input, output, process.env.D1_BACKUP_PASSPHRASE)
      .then(() => console.log('Backup operation completed.'))
      .catch((error) => { console.error(error.message); process.exitCode = 1; });
  }
}
