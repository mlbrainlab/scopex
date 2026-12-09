import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    // Tests read @scopex/shared from its TypeScript source, like `npm run server`.
    ssr: { resolve: { conditions: ['source', ...defaultServerConditions] } },
    resolve: { conditions: ['source', ...defaultServerConditions] },
    test: {
        name: 'api',
        environment: 'node',
    },
});
