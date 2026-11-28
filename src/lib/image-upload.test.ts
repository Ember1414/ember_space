import { describe, expect, it, vi } from 'vitest';
import { uploadContentImage } from './image-upload';
import type { KVNamespaceLike } from './db';

vi.mock('cloudflare:workers', () => ({ env: {} }));

function store() {
  const put = vi.fn();
  const kv: KVNamespaceLike = { put, get: async () => null, delete: async () => undefined,
    list: async () => ({ keys: [], list_complete: true }) };
  return { kv, put };
}

function upload(bytes: Uint8Array, contentType = 'image/png'): Request {
  const form = new FormData();
  form.append('file', new File([bytes as Uint8Array<ArrayBuffer>], 'cover.png', { type: contentType }));
  return new Request('https://example.test/api/projects/cover', { method: 'POST', body: form });
}

describe('bounded image uploads', () => {
  it('stores images using detected format instead of client-provided content type', async () => {
    const { kv, put } = store();
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const response = await uploadContentImage(upload(bytes, 'text/plain'), { IMAGES_KV: kv });
    expect(response.status).toBe(201);
    expect(put.mock.calls[0][0]).toMatch(/\.png$/);
  });

  it('rejects oversized streamed bodies even when the declared length is misleading', async () => {
    const { kv, put } = store();
    // Model network multipart bytes, avoiding undici's FormData generator cancellation race.
    const encoded = upload(new Uint8Array(6 * 1024 * 1024));
    const request = new Request(encoded.url, { method: 'POST', headers: encoded.headers, body: await encoded.arrayBuffer() });
    request.headers.set('content-length', '1');
    const response = await uploadContentImage(request, { IMAGES_KV: kv });
    expect(response.status).toBe(413);
    expect(put).not.toHaveBeenCalled();
  });

  it('rejects non-image content before it reaches storage', async () => {
    const { kv, put } = store();
    expect((await uploadContentImage(upload(new TextEncoder().encode('<svg>untrusted</svg>')), { IMAGES_KV: kv })).status).toBe(415);
    expect(put).not.toHaveBeenCalled();
  });
});
