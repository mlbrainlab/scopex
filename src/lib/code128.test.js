import { describe, expect, test } from 'vitest';
import { bars, encode, PATTERNS } from './code128';

// Bit strings (1 = bar module) from the Code 128 specification.
const bits = (value) =>
    PATTERNS[value]
        .split('')
        .map((w, i) => (i % 2 === 0 ? '1' : '0').repeat(Number(w)))
        .join('');

describe('Code 128', () => {
    test('every symbol is 11 modules with an even bar total (the stop is 13)', () => {
        expect(PATTERNS).toHaveLength(107);
        PATTERNS.forEach((p, value) => {
            const widths = p.split('').map(Number);
            expect(widths.reduce((a, b) => a + b, 0), `symbol ${value}`).toBe(value === 106 ? 13 : 11);
            expect(widths.filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0) % 2, `symbol ${value}`).toBe(0);
        });
        expect(new Set(PATTERNS).size).toBe(107);
    });

    test('start, stop and sample symbols match the published bit patterns', () => {
        expect(bits(103)).toBe('11010000100'); // Start A
        expect(bits(104)).toBe('11010010000'); // Start B
        expect(bits(105)).toBe('11010011100'); // Start C
        expect(bits(106)).toBe('1100011101011'); // Stop
        expect(bits(0)).toBe('11011001100');
        expect(bits(100)).toBe('10111101110'); // Code B
    });

    test('digits use set C with a modulo-103 check symbol', () => {
        // 12 34 56: (105 + 12×1 + 34×2 + 56×3) mod 103 = 353 mod 103 = 44
        expect(encode('123456')).toEqual([105, 12, 34, 56, 44, 106]);
        const specimen = encode('261208004201');
        expect(specimen.slice(0, 7)).toEqual([105, 26, 12, 8, 0, 42, 1]);
        expect(specimen).toHaveLength(9);
    });

    test('an odd number of digits switches to set B for the last one', () => {
        // 12 34 then Code B (100) and "5" (21): (105 + 12 + 68 + 300 + 84) mod 103 = 569 mod 103 = 54
        expect(encode('12345')).toEqual([105, 12, 34, 100, 21, 54, 106]);
    });

    test('text uses set B', () => {
        // "Hi": H=40, i=73: (104 + 40 + 146) mod 103 = 290 mod 103 = 84
        expect(encode('Hi')).toEqual([104, 40, 73, 84, 106]);
        expect(() => encode('é')).toThrow();
        expect(() => encode('')).toThrow();
    });

    test('bars include quiet zones and start and end on a bar', () => {
        const { bars: list, width } = bars('123456');
        // 10 quiet + 5 symbols × 11 + stop 13 + 10 quiet
        expect(width).toBe(10 + 5 * 11 + 13 + 10);
        expect(list[0].x).toBe(10);
        const last = list[list.length - 1];
        expect(last.x + last.w).toBe(width - 10);
    });
});
