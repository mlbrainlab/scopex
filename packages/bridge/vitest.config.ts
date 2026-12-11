import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    // Tests read @scopex/shared and @scopex/api from their source, as `npm run bridge` does.
    ssr: { resolve: { conditions: ['source', ...defaultServerConditions] } },
    resolve: { conditions: ['source', ...defaultServerConditions] },
    test: {
        name: 'bridge',
        environment: 'node',
    },
});
