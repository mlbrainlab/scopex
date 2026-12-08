import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { put, get } from '@vercel/blob';

// Private Vercel Blob store (needs BLOB_READ_WRITE_TOKEN). Files are never
// public: downloads are streamed through the API. Uploads go through the
// function, so Vercel's 4.5 MB request body limit applies.
export function createVercelBlobStorage(sdk = { put, get }) {
    return {
        name: 'vercel-blob',
        async put(buffer, { contentType } = {}) {
            const result = await sdk.put(`attachments/${randomUUID()}`, buffer, {
                access: 'private',
                contentType,
                addRandomSuffix: false,
            });
            return result.pathname;
        },
        async get(key) {
            const result = await sdk.get(key, { access: 'private', useCache: false });
            if (!result || !result.stream) return null;
            return Readable.fromWeb(result.stream);
        },
    };
}
