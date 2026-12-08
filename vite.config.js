import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
    plugins: [react()],
    // Only REACT_APP_* variables reach the browser bundle; MONGO_URI never does.
    envPrefix: 'REACT_APP_',
    build: {
        // Served by server.js in Docker; vercel.json's outputDirectory points here too.
        outDir: 'build',
    },
    server: {
        port: 3000,
        // In development the API server (npm run server) answers /api. The
        // browser's Origin header is passed through; the API trusts the Vite
        // dev ports (see TRUSTED_ORIGINS in server/config.js).
        proxy: {
            '/api': 'http://localhost:4600',
        },
    },
    test: {
        environment: 'jsdom',
        globals: true,
        setupFiles: './src/setupTests.js',
    },
});
