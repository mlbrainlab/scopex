import { describe, expect, test } from 'vitest';
import { formatDate, isExponentForm, parseDate, splitList } from './cells.js';

describe('parseDate', () => {
    test('reads each format and only that format', () => {
        expect(parseDate('2000-03-04', 'YYYY-MM-DD')).toBe('2000-03-04');
        expect(parseDate('03/04/2000', 'DD/MM/YYYY')).toBe('2000-04-03');
        expect(parseDate('03/04/2000', 'MM/DD/YYYY')).toBe('2000-03-04');
        expect(parseDate('3.4.2000', 'DD/MM/YYYY')).toBe('2000-04-03');
        expect(parseDate('2000-03-04', 'DD/MM/YYYY')).toBeNull();
        expect(parseDate('03/04/2000', 'YYYY-MM-DD')).toBeNull();
    });

    test('refuses days that do not exist', () => {
        expect(parseDate('31/02/2000', 'DD/MM/YYYY')).toBeNull();
        expect(parseDate('29/02/2001', 'DD/MM/YYYY')).toBeNull();
        expect(parseDate('29/02/2000', 'DD/MM/YYYY')).toBe('2000-02-29');
        expect(parseDate('13/13/2000', 'MM/DD/YYYY')).toBeNull();
        expect(parseDate('', 'YYYY-MM-DD')).toBeNull();
        expect(parseDate('yesterday', 'YYYY-MM-DD')).toBeNull();
    });

    test('formatDate writes a date back in a chosen format', () => {
        expect(formatDate('2000-04-03', 'DD/MM/YYYY')).toBe('03/04/2000');
        expect(formatDate('2000-04-03', 'MM/DD/YYYY')).toBe('04/03/2000');
        expect(parseDate(formatDate('1999-12-31', 'MM/DD/YYYY'), 'MM/DD/YYYY')).toBe('1999-12-31');
    });
});

test('isExponentForm spots IDs a spreadsheet turned into numbers', () => {
    expect(isExponentForm('2.61208E+11')).toBe(true);
    expect(isExponentForm('1e5')).toBe(true);
    expect(isExponentForm('261208004201')).toBe(false);
    expect(isExponentForm('00123')).toBe(false);
    expect(isExponentForm('E-12')).toBe(false);
});

test('splitList', () => {
    expect(splitList('CBC; LFT')).toEqual(['CBC', 'LFT']);
    expect(splitList('CBC,LFT | UA')).toEqual(['CBC', 'LFT', 'UA']);
    expect(splitList(' ')).toEqual([]);
});
