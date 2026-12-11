import { defineConfig } from 'vitest/config';

// One `npm test` runs every package's tests, each with its own environment:
// web in jsdom, the others in Node.
export default defineConfig({
    test: {
        projects: ['packages/shared', 'packages/api', 'packages/web', 'packages/bridge'],
    },
});
