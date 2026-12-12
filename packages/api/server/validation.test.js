// The requirements in docs/validation/requirements.json name the tests that
// verify them. This keeps that trace from going stale: every file named
// still exists, and the text it must match still appears in it (each part
// of "describe > test" separately). npm run validate checks the full names
// and results.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { requirements } = JSON.parse(readFileSync(path.join(root, 'docs/validation/requirements.json'), 'utf8'));

test('requirements have unique ids, text and at least one test', () => {
    const ids = requirements.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of requirements) {
        expect(r.id).toMatch(/^[A-Z]+-\d+$/);
        expect(r.text.length).toBeGreaterThan(20);
        expect(r.tests.length).toBeGreaterThan(0);
    }
});

test('every test a requirement names still exists', () => {
    const missing = [];
    for (const r of requirements) {
        for (const ref of r.tests) {
            const file = path.join(root, ref.file);
            if (!/\.test\.(js|jsx|ts|tsx)$/.test(ref.file) || !existsSync(file)) {
                missing.push(`${r.id}: ${ref.file} (no such test file)`);
                continue;
            }
            if (!ref.match) continue;
            const source = readFileSync(file, 'utf8');
            const parts = ref.match.split(' >').map((p) => p.trim()).filter(Boolean);
            for (const part of parts) if (!source.includes(part)) missing.push(`${r.id}: ${ref.file} has no test named with "${part}"`);
        }
    }
    expect(missing).toEqual([]);
});
