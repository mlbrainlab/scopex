// Vercel entry point: every /api/* request is rewritten here (see vercel.json)
// and handled by the same Express app the Docker install runs.
import { createApp } from '../packages/api/server/app.js';

export default createApp({ serveStatic: false });
