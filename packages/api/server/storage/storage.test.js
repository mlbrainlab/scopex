// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { createLocalStorage } from './local.js';
import { createVercelBlobStorage } from './vercel-blob.js';

describe('local storage', () => {
    test('round-trips a file and refuses keys outside its directory', async () => {
        const dir = await mkdtemp(path.join(tmpdir(), 'scopex-store-'));
        try {
            const store = createLocalStorage({ dir });
            const key = await store.put(Buffer.from('hello'));
            expect(key).toMatch(/^\d{4}\/\d{2}\/[0-9a-f-]{36}$/);
            expect(await text(await store.get(key))).toBe('hello');
            expect(await store.get('2026/01/missing')).toBeNull();
            await expect(store.get('../../etc/passwd')).rejects.toThrow(/Invalid storage key/);
            // Deleting twice is fine; outside the directory is refused.
            await store.delete(key);
            expect(await store.get(key)).toBeNull();
            await store.delete(key);
            await expect(store.delete('../../etc/passwd')).rejects.toThrow(/Invalid storage key/);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});

describe('vercel blob storage', () => {
    test('stores files privately and streams them back', async () => {
        const sdk = {
            put: vi.fn(async (pathname) => ({ pathname })),
            get: vi.fn(async () => ({ statusCode: 200, stream: new Blob(['hello']).stream() })),
            del: vi.fn(async () => {}),
        };
        const store = createVercelBlobStorage(sdk);
        const key = await store.put(Buffer.from('hello'), { contentType: 'text/plain' });

        expect(key).toMatch(/^attachments\/[0-9a-f-]{36}$/);
        expect(sdk.put).toHaveBeenCalledWith(key, expect.any(Buffer), expect.objectContaining({ access: 'private', contentType: 'text/plain' }));
        expect(await text(await store.get(key))).toBe('hello');
        expect(sdk.get).toHaveBeenCalledWith(key, expect.objectContaining({ access: 'private' }));
        await store.delete(key);
        expect(sdk.del).toHaveBeenCalledWith(key);
    });

    test('returns null for a missing blob', async () => {
        const store = createVercelBlobStorage({ put: vi.fn(), get: vi.fn(async () => null) });
        expect(await store.get('attachments/none')).toBeNull();
    });
});
