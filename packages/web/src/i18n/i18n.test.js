// @vitest-environment node
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import en from './en.js';
import { t } from './index.js';

function sourceFiles(dir) {
    return readdirSync(dir).flatMap((name) => {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) return sourceFiles(full);
        return /\.(jsx?|tsx?)$/.test(name) && !/\.test\./.test(name) ? [full] : [];
    });
}

test('every UI text key used in the app exists', () => {
    const missing = [];
    for (const file of sourceFiles(path.resolve(import.meta.dirname, '..'))) {
        const text = readFileSync(file, 'utf8');
        for (const [, key] of text.matchAll(/\bt\(\s*'([a-zA-Z][\w.]*)'/g)) if (!(key in en)) missing.push(`${key} (${path.basename(file)})`);
    }
    expect(missing).toEqual([]);
});

test('keys built at runtime exist for every value', () => {
    const families = {
        status: ['ordered', 'in_progress', 'completed', 'cancelled', 'awaiting_collection', 'collected', 'received', 'rejected', 'not_started', 'draft', 'correcting', 'awaiting_review', 'released'],
        flag: ['N', 'L', 'H', 'LL', 'HH', 'A'],
        'results.problem': ['missing', 'invalid', 'unknown'],
        'dashboard.tab': ['overview', 'legacy'],
        review: ['notFound', 'loadError'],
        'worklist.filter': ['open', 'ordered', 'in_progress', 'completed', 'cancelled', 'all'],
        sex: ['F', 'M', 'O', 'U'],
        'order.priority': ['routine', 'urgent'],
        'catalogue.type': ['numeric', 'text', 'choice', 'longtext'],
        'catalogue.sex': ['any', 'F', 'M'],
        'settings.label': ['showDob', 'showPanels', 'showCollected'],
        specimen: ['collected', 'received'],
        order: ['notFound', 'loadError'],
        role: ['technician', 'verifier', 'admin', 'technician.description', 'verifier.description', 'admin.description'],
        'import.field': ['ignore', 'accession', 'panel', 'code', 'value', 'unit', 'mrn', 'familyName', 'givenName', 'dob', 'sex', 'phone', 'panels', 'priority', 'clinician', 'notes', 'externalId'],
        'import.status': ['ready', 'warning', 'skip', 'error', 'imported', 'skipped', 'failed'],
        'import.kind': ['results', 'orders', 'results.help', 'orders.help'],
        'import.step': ['file', 'map', 'preview', 'done'],
        'import.layout': ['wide', 'long', 'wide.help', 'long.help'],
        'import.dateFormat': ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY'],
        'import.fileError': ['unsupported', 'unreadable', 'empty'],
        'import.patient': ['new', 'existing'],
        connection: ['connected', 'listening', 'connecting', 'disconnected', 'error', 'unsupported', 'unknown'],
        messageStatus: ['matched', 'imported', 'resolved', 'partial', 'unmatched', 'received', 'qc', 'duplicate', 'error'],
        'unmatched.status': ['open', 'resolved', 'discarded'],
        'instruments.kind': ['tcp-server', 'tcp-client', 'serial', 'tcp-server.help', 'tcp-client.help', 'serial.help'],
        'instruments.driver': ['hl7', 'astm'],
        'instruments.parity': ['none', 'even', 'odd'],
        'instruments.mode': ['draft', 'review', 'draft.help', 'review.help'],
        'audit.problem': ['edited', 'link', 'missing', 'repeated', 'start', 'earlier', 'unchained', 'expected_changed', 'expected_missing'],
    };
    for (const [prefix, values] of Object.entries(families)) for (const v of values) expect(en, `${prefix}.${v}`).toHaveProperty([`${prefix}.${v}`]);
});

test('placeholders and plurals', () => {
    expect(t('order.title', { accession: '261208-0001' })).toBe('Order 261208-0001');
    expect(t('worklist.count', { count: 1 })).toBe('1 order');
    expect(t('worklist.count', { count: 3 })).toBe('3 orders');
    expect(t('no.such.key')).toBe('no.such.key');
});
