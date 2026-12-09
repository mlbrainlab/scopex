// Runs Scopex as a long-lived server: Docker, a lab server, or local development.
import { createApp } from './server/app.js';
import { config } from './server/config.js';
import { connectDb } from './server/db.js';
import { logger } from './server/logger.js';

await connectDb();
createApp().listen(config.port, () => {
    logger.info({ port: config.port, serveStatic: config.serveStatic }, 'Scopex server listening');
});
