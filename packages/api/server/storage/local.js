import { createReadStream } from 'node:fs';
import { mkdir, writeFile, stat, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

// Files on a local disk or Docker volume. Keys are generated here and never
// contain user input, so they can't escape the storage directory.
export function createLocalStorage({ dir }) {
    const root = path.resolve(dir);
    const resolve = (key) => {
        const full = path.resolve(root, key);
        if (!full.startsWith(root + path.sep)) throw new Error('Invalid storage key');
        return full;
    };

    return {
        name: 'local',
        async put(buffer) {
            const now = new Date();
            const key = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}`;
            const full = resolve(key);
            await mkdir(path.dirname(full), { recursive: true });
            await writeFile(full, buffer, { flag: 'wx' });
            return key;
        },
        async get(key) {
            const full = resolve(key);
            try {
                await stat(full);
            } catch {
                return null;
            }
            return createReadStream(full);
        },
        // Gone already counts as deleted, so a purge cut short can run again.
        async delete(key) {
            try {
                await unlink(resolve(key));
            } catch (err) {
                if (err.code !== 'ENOENT') throw err;
            }
        },
    };
}
