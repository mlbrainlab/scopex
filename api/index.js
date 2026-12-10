// Vercel entry point: every /api/* request is rewritten here (see vercel.json)
// and handled by the same Express app the Docker install runs. It loads the
// compiled API (packages/api/dist, built by `npm run build`): Vercel's function
// bundler doesn't carry TypeScript source files.
import { createApp } from '@scopex/api/app';

export default createApp({ serveStatic: false });
