import { defineConfig } from 'vitest/config';

// One `npm test` runs every package's tests, each with its own environment:
// web in jsdom, api and shared in Node.
export default defineConfig({
    test: {
        projects: ['packages/shared', 'packages/api', 'packages/web'],
    },
});
