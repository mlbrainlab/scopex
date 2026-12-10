import { fileURLToPath } from 'node:url';
import { defineConfig, defaultClientConditions } from 'vite';
import react from '@vitejs/plugin-react';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
    plugins: [react()],
    // @scopex/shared is read from its TypeScript source (the "source" export
    // condition), so the web app never needs it built first.
    resolve: {
        conditions: ['source', ...defaultClientConditions],
    },
    // .env files live at the repository root. Only REACT_APP_* variables reach
    // the browser bundle; MONGO_URI never does.
    envDir: repoRoot,
    envPrefix: 'REACT_APP_',
    build: {
        // The repository's build/ folder: served by the API in Docker, and
        // vercel.json's outputDirectory points there too.
        outDir: `${repoRoot}build`,
        emptyOutDir: true,
    },
    server: {
        port: 3000,
        // In development the API server (npm run server) answers /api. The
        // browser's Origin header is passed through; the API trusts the Vite
        // dev ports (see TRUSTED_ORIGINS in packages/api/server/config.js).
        proxy: {
            '/api': 'http://localhost:4600',
        },
    },
    test: {
        name: 'web',
        environment: 'jsdom',
        globals: true,
        setupFiles: './src/setupTests.js',
    },
});
