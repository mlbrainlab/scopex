import { describe, expect, test } from 'vitest';
import { buildOru, type OruInput } from './oru.ts';
import { parseMessage, value, components } from './message.ts';

// Synthetic data only.
const base: OruInput = {
    controlId: 'SXR0001',
    at: new Date('2026-12-11T10:00:00Z'),
    sender: { app: 'SCOPEX', facility: 'Demo Lab' },
    receiver: { app: 'HIS', facility: 'GENERAL' },
    patient: { mrn: 'EMR-1', familyName: 'Wardley', givenName: 'Noor', dob: '1975-03-02', sex: 'F' },
    placer: 'PL-1',
    accession: '261211-0001',
    clinician: 'Rosa Hale',
    test: { code: 'FBC', name: 'Blood count', system: 'L' },
    collectedAt: new Date('2026-12-11T08:30:00Z'),
    verifiedAt: new Date('2026-12-11T09:45:00Z'),
    correction: false,
    comment: 'Sample slightly haemolysed',
    values: [
        { key: 'HGB', label: 'Hemoglobin', type: 'numeric', value: '13.4', num: 13.4, unit: 'g/dL', refRange: { low: 12, high: 16 }, flag: 'N', loinc: '718-7' },
        { key: 'CRP', label: 'CRP', type: 'numeric', value: '<5', num: 5, comparator: '<', unit: 'mg/L', refRange: { high: 5 } },
        { key: 'NOTE', label: 'Film', type: 'text', value: 'Target cells ^ seen | rare', unit: '' },
        { key: 'EMPTY', label: 'Not done', type: 'numeric', value: '' },
    ],
};

describe('ORU^R01 out', () => {
    test('header, patient, order and results', () => {
        const msg = parseMessage(buildOru(base));
        const seg = (name: string, i = 0) => msg.segments.filter((s) => s.name === name)[i];
        const enc = msg.encoding;
        expect(components(seg('MSH'), 9, enc)).toEqual(['ORU', 'R01', 'ORU_R01']);
        expect(value(seg('MSH'), 10, enc)).toBe('SXR0001');
        expect(value(seg('MSH'), 5, enc)).toBe('HIS');
        expect(value(seg('MSH'), 18, enc)).toBe('UNICODE UTF-8');
        // Original mode: an empty MSH-15/16, so the EMR sends an ACK.
        expect([value(seg('MSH'), 15, enc), value(seg('MSH'), 16, enc)]).toEqual(['', '']);
        expect(value(seg('PID'), 3, enc)).toBe('EMR-1');
        expect(value(seg('PID'), 7, enc)).toBe('19750302');
        expect(value(seg('ORC'), 2, enc)).toBe('PL-1');
        expect(value(seg('OBR'), 3, enc)).toBe('261211-0001');
        expect(value(seg('OBR'), 4, enc)).toBe('FBC');
        expect(value(seg('OBR'), 7, enc)).toBe('20261211083000+0000');
        expect(value(seg('OBR'), 16, enc, { component: 2 })).toBe('Rosa Hale');
        expect(value(seg('ORC'), 12, enc, { component: 2 })).toBe('Rosa Hale');
        expect(value(seg('OBR'), 22, enc)).toBe('20261211094500+0000');
        expect(value(seg('OBR'), 25, enc)).toBe('F');
        expect(value(seg('NTE'), 3, enc)).toBe('Sample slightly haemolysed');
        expect(msg.segments.filter((s) => s.name === 'OBX')).toHaveLength(3);
        const hgb = seg('OBX', 0);
        expect([value(hgb, 2, enc), value(hgb, 3, enc), value(hgb, 3, enc, { component: 3 }), value(hgb, 3, enc, { component: 4 }), value(hgb, 5, enc), value(hgb, 6, enc), value(hgb, 7, enc), value(hgb, 8, enc), value(hgb, 11, enc)]).toEqual([
            'NM',
            '718-7',
            'LN',
            'HGB',
            '13.4',
            'g/dL',
            '12-16',
            'N',
            'F',
        ]);
        const crp = seg('OBX', 1);
        expect([value(crp, 2, enc), components(crp, 5, enc), value(crp, 7, enc)]).toEqual(['SN', ['<', '5'], '<5']);
        // Delimiters in text are escaped, so they can't break the message.
        expect(value(seg('OBX', 2), 5, enc)).toBe('Target cells ^ seen | rare');
    });

    test('a correction is marked C', () => {
        const msg = parseMessage(buildOru({ ...base, correction: true, comment: '' }));
        expect(value(msg.segments.find((s) => s.name === 'OBR'), 25, msg.encoding)).toBe('C');
        expect(msg.segments.filter((s) => s.name === 'OBX').every((s) => value(s, 11, msg.encoding) === 'C')).toBe(true);
        expect(msg.segments.some((s) => s.name === 'NTE')).toBe(false);
    });
});
