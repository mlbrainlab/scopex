import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
    plugins: [react()],
    // Only REACT_APP_* variables reach the browser bundle; MONGO_URI never does.
    envPrefix: 'REACT_APP_',
    build: {
        // vercel.json's static build expects the output in build/
        outDir: 'build',
    },
    server: {
        port: 3000,
        // In development the Express server (npm run server) answers /api.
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
