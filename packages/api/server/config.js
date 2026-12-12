import { config as loadEnv } from 'dotenv';

// Local development reads .env.local, then .env (the first file wins for a
// variable). Docker and Vercel pass real environment variables instead, and
// those always win over files. Tests never read them, so a developer's own
// settings (demo mode, a database) can't change what the tests see.
if (!process.env.VITEST) loadEnv({ path: ['.env.local', '.env'], quiet: true });

const env = process.env;
const isProd = env.NODE_ENV === 'production';

function required(name, fallbackForDev) {
    const value = env[name] || (isProd ? undefined : fallbackForDev);
    if (!value) throw new Error(`Missing required environment variable ${name}. See .env.example.`);
    return value;
}

const list = (v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);

export const config = {
    isProd,
    isTest: env.NODE_ENV === 'test' || Boolean(env.VITEST),
    port: Number(env.PORT) || 4600,
    mongoUri: required('MONGO_URI', 'mongodb://localhost:27017/scopex'),
    auth: {
        secret: required('BETTER_AUTH_SECRET', 'dev-only-secret-change-me-0123456789abcdef'),
        // Public URL of the app. On Vercel previews, fall back to the deployment URL.
        baseURL:
            env.BETTER_AUTH_URL ||
            (env.VERCEL_URL ? `https://${env.VERCEL_URL}` : `http://localhost:${Number(env.PORT) || 4600}`),
        // Browser origins allowed to call the auth API (the Vite dev server in development).
        trustedOrigins: [
            ...list(env.TRUSTED_ORIGINS),
            ...[env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL].filter(Boolean).map((h) => `https://${h}`),
            ...(isProd ? [] : ['http://localhost:3000', 'http://localhost:3001', 'http://localhost:5173']),
        ],
    },
    storage: {
        driver: env.STORAGE_DRIVER || 'local',
        localDir: env.STORAGE_DIR || './data/uploads',
        maxUploadMb: Number(env.MAX_UPLOAD_MB) || 20,
    },
    // Serve the built web app from this process (Docker / single-server installs).
    serveStatic: env.SERVE_STATIC ? env.SERVE_STATIC === 'true' : isProd && !env.VERCEL,
    // Test accounts on the sign-in screen (see server/demo.js). Off unless set.
    demo: env.DEMO_MODE === 'true',
    // Bearer token for /api/v1/metrics; unset (or shorter than 32
    // characters), the endpoint doesn't exist.
    monitoringToken: (env.MONITORING_TOKEN ?? '').length >= 32 ? env.MONITORING_TOKEN : '',
    logLevel: env.LOG_LEVEL || (isProd ? 'info' : 'debug'),
};
