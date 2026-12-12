import { config } from '../config.js';
import { createLocalStorage } from './local.js';
import { createVercelBlobStorage } from './vercel-blob.js';

// Storage drivers share one interface:
//   put(buffer, { contentType }) -> key
//   get(key) -> Node readable stream, or null if missing
//   delete(key) -> removes the file; already gone is fine
export function createStorage(options = config.storage) {
    switch (options.driver) {
        case 'local':
            return createLocalStorage({ dir: options.localDir });
        case 'vercel-blob':
            return createVercelBlobStorage();
        default:
            throw new Error(`Unknown STORAGE_DRIVER "${options.driver}". Use "local" or "vercel-blob".`);
    }
}
