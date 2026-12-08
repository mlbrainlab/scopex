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
        // Drop the Origin header so server.js's CORS allowlist doesn't reject
        // proxied calls when Vite falls back to a port other than 3000.
        proxy: {
            '/api': {
                target: 'http://localhost:4600',
                configure: (proxy) => proxy.on('proxyReq', (req) => req.removeHeader('origin')),
            },
        },
    },
    test: {
        environment: 'jsdom',
        globals: true,
        setupFiles: './src/setupTests.js',
    },
});
