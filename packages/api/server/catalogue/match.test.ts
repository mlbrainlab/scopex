// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { sameUnit } from './match.ts';

describe('units', () => {
    test('micro signs, case and spaces', () => {
        expect(sameUnit('µmol/L', 'μmol/l')).toBe(true);
        expect(sameUnit('g / dL', 'g/dl')).toBe(true);
        expect(sameUnit('g/dL', 'mg/dL')).toBe(false);
    });

    test('powers of ten written in ASCII, as analyzers send them', () => {
        for (const u of ['×10⁹/L', 'x10^9/L', '10*9/L', '10^9/L', '10E9/L', 'X10*9/l']) expect(sameUnit(u, '×10⁹/L')).toBe(true);
        expect(sameUnit('10*12/L', '×10¹²/L')).toBe(true);
        expect(sameUnit('10*9/L', '×10¹²/L')).toBe(false);
        expect(sameUnit('10*3/µL', '×10⁹/L')).toBe(false);
    });
});
