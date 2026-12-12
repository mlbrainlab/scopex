import monitoringRouter from './routes/monitoring.ts';
import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { toNodeHandler } from 'better-auth/node';
import { config } from './config.js';
import { connectDb } from './db.js';
import { getAuth } from './auth.js';
import { requestLogger } from './logger.js';
import { loadSession } from './middleware/session.js';
import { errorHandler, notFound } from './middleware/errors.js';
import { submissionsRouter } from './routes/submissions.js';
import { attachmentsRouter } from './routes/attachments.js';
import { settingsRouter } from './routes/settings.js';
import { panelsRouter } from './routes/panels.js';
import { patientsRouter } from './routes/patients.js';
import { ordersRouter } from './routes/orders.js';
import { specimensRouter } from './routes/specimens.js';
import { reportsRouter } from './routes/reports.js';
import { importsRouter } from './routes/imports.ts';
import { orderAttachmentsRouter } from './routes/orderAttachments.ts';
import { statsRouter } from './routes/stats.js';
import { bridgeApiRouter } from './routes/bridgeApi.ts';
import { bridgesRouter } from './routes/bridges.ts';
import { instrumentsRouter } from './routes/instruments.ts';
import { messagesRouter } from './routes/messages.ts';
import { unmatchedRouter } from './routes/unmatched.ts';
import { printersRouter, printJobsRouter } from './routes/printers.ts';
import { endpointsRouter } from './routes/endpoints.ts';
import { deliveriesRouter } from './routes/deliveries.ts';
import { auditRouter } from './routes/audit.js';
import { meRouter, usersRouter } from './routes/users.js';
import { createStorage } from './storage/index.js';
import { demoRouter } from './demo.js';
import { fhirRouter } from './fhir/router.ts';
import { fhirClientsRouter } from './routes/fhirClients.ts';
import { retentionRouter } from './routes/retention.ts';
import { logger } from './logger.js';

// The one Express app. server.js runs it as a server (Docker, local dev);
// api/index.js exports it as a Vercel function.
export function createApp({ storage = createStorage(), serveStatic = config.serveStatic, staticDir = 'build', demo = config.demo } = {}) {
    const app = express();
    app.locals.demo = demo;
    app.disable('x-powered-by');
    app.set('trust proxy', 1);

    app.use(
        helmet({
            contentSecurityPolicy: {
                directives: {
                    'default-src': ["'self'"],
                    'script-src': ["'self'"],
                    // React sets inline style attributes; Google Fonts serves the Inter stylesheet.
                    'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
                    'font-src': ["'self'", 'https://fonts.gstatic.com'],
                    'img-src': ["'self'", 'data:', 'blob:'],
                    'connect-src': ["'self'"],
                    'frame-ancestors': ["'none'"],
                    'form-action': ["'self'"],
                    'object-src': ["'none'"],
                    'base-uri': ["'self'"],
                },
            },
        }),
    );
    app.use(requestLogger());

    app.get('/api/v1/health', (_req, res) => res.json({ ok: true }));
    // Readiness and metrics connect to the database themselves.
    app.use('/api/v1', monitoringRouter());

    // Everything below needs the database.
    app.use('/api', async (_req, _res, next) => {
        try {
            await connectDb();
            next();
        } catch (err) {
            next(err);
        }
    });

    // better-auth reads the raw body itself, so it is mounted before express.json().
    app.all('/api/auth/{*any}', async (req, res, next) => {
        try {
            await toNodeHandler(await getAuth())(req, res);
        } catch (err) {
            next(err);
        }
    });

    // FHIR R4 for other systems: its own tokens, no session cookie.
    app.use('/fhir/r4', fhirRouter());

    // The lab bridge signs its requests over the exact bytes sent, so its
    // routes read the body themselves, before the JSON parser below.
    app.use('/api/v1/bridge', bridgeApiRouter());

    app.use('/api', express.json({ limit: '1mb' }), loadSession);
    app.use('/api/v1/submissions', submissionsRouter());
    app.use('/api/v1/attachments', attachmentsRouter({ storage }));
    app.use('/api/v1/settings', settingsRouter());
    app.use('/api/v1/panels', panelsRouter());
    app.use('/api/v1/patients', patientsRouter());
    app.use('/api/v1/orders/:accession/attachments', orderAttachmentsRouter({ storage }));
    app.use('/api/v1/orders', ordersRouter());
    app.use('/api/v1/specimens', specimensRouter());
    app.use('/api/v1/reports', reportsRouter());
    app.use('/api/v1/imports', importsRouter({ storage }));
    app.use('/api/v1/stats', statsRouter());
    app.use('/api/v1/bridges', bridgesRouter());
    app.use('/api/v1/instruments', instrumentsRouter());
    app.use('/api/v1/messages', messagesRouter());
    app.use('/api/v1/unmatched', unmatchedRouter());
    app.use('/api/v1/endpoints', endpointsRouter());
    app.use('/api/v1/deliveries', deliveriesRouter());
    app.use('/api/v1/printers', printersRouter());
    app.use('/api/v1/print-jobs', printJobsRouter());
    app.use('/api/v1/fhir-clients', fhirClientsRouter());
    app.use('/api/v1/retention', retentionRouter({ storage }));
    app.use('/api/v1/audit', auditRouter());
    app.use('/api/v1/me', meRouter());
    app.use('/api/v1/users', usersRouter());
    if (demo) {
        logger.warn('DEMO_MODE is on: demo accounts, admin included, are listed on the sign-in screen');
        app.use('/api/v1/demo', demoRouter());
    }
    app.use('/api', notFound);

    if (serveStatic) {
        const root = path.resolve(staticDir);
        if (!existsSync(path.join(root, 'index.html'))) {
            throw new Error(`SERVE_STATIC is on but ${root}/index.html is missing. Run "npm run build" first.`);
        }
        app.use(express.static(root, { index: false, maxAge: '1h' }));
        // Single-page app: any other GET returns index.html.
        app.get('/{*any}', (_req, res) => res.sendFile(path.join(root, 'index.html')));
    }

    app.use(errorHandler);
    return app;
}
