// Adds DOM matchers such as toBeInTheDocument() to Vitest's expect.
import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// findBy* and waitFor give up after 1 s by default: enough alone, but not
// always when the whole suite runs in parallel on a busy machine.
configure({ asyncUtilTimeout: 4000 });
