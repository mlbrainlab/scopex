import { describe, expect, test } from 'vitest';
import { ageInDays, flagFor, parseMeasurement, parseNumber, pickRange, rangeText } from './flags.js';

const ADULT = 18 * 365;
const hb = {
    type: 'numeric',
    criticalLow: 7,
    criticalHigh: 20,
    refRanges: [
        { sex: 'F', ageFromDays: ADULT, low: 12, high: 15.5 },
        { sex: 'M', ageFromDays: ADULT, low: 13.5, high: 17.5 },
        { sex: 'any', ageFromDays: 0, ageToDays: ADULT, low: 11, high: 16 },
    ],
};

describe('ageInDays', () => {
    test('counts whole days and refuses bad or future dates', () => {
        expect(ageInDays('2000-01-01', new Date('2000-01-11T12:00:00Z'))).toBe(10);
        expect(ageInDays('2000-01-01', new Date('2000-01-01T23:00:00Z'))).toBe(0);
        expect(ageInDays('', new Date())).toBeNull();
        expect(ageInDays('2030-01-01', new Date('2026-01-01'))).toBeNull();
    });
});

describe('pickRange', () => {
    test('picks by sex and age', () => {
        expect(pickRange(hb.refRanges, { sex: 'F', ageDays: 40 * 365 })?.low).toBe(12);
        expect(pickRange(hb.refRanges, { sex: 'M', ageDays: 40 * 365 })?.low).toBe(13.5);
        expect(pickRange(hb.refRanges, { sex: 'M', ageDays: 5 * 365 })?.low).toBe(11);
    });

    test('a range limited by age needs a known age; one limited by sex needs that sex', () => {
        expect(pickRange(hb.refRanges, { sex: 'F', ageDays: null })).toBeNull();
        expect(pickRange(hb.refRanges, { sex: 'U', ageDays: 40 * 365 })).toBeNull();
        expect(pickRange([{ sex: 'any', low: 1, high: 2 }], { sex: 'O', ageDays: null })?.low).toBe(1);
    });

    test('the age limits include the start day and exclude the end day', () => {
        expect(pickRange(hb.refRanges, { sex: 'F', ageDays: ADULT })?.low).toBe(12);
        expect(pickRange(hb.refRanges, { sex: 'F', ageDays: ADULT - 1 })?.low).toBe(11);
    });

    test('a range for the patient’s sex wins over one for any sex', () => {
        const ranges = [{ sex: 'any', low: 1 }, { sex: 'F', low: 2 }];
        expect(pickRange(ranges, { sex: 'F' })?.low).toBe(2);
        expect(pickRange(ranges, { sex: 'M' })?.low).toBe(1);
    });
});

describe('flagFor', () => {
    const range = { low: 12, high: 15.5 };
    test('low, high and normal, with the limits counted as normal', () => {
        expect(flagFor(hb, '11.9', range)).toBe('L');
        expect(flagFor(hb, '12', range)).toBe('N');
        expect(flagFor(hb, '15.5', range)).toBe('N');
        expect(flagFor(hb, '15.6', range)).toBe('H');
    });

    test('critical limits win over the range, and the limit itself is not critical', () => {
        expect(flagFor(hb, '6.9', range)).toBe('LL');
        expect(flagFor(hb, '7', range)).toBe('L');
        expect(flagFor(hb, '20', range)).toBe('H');
        expect(flagFor(hb, '20.1', range)).toBe('HH');
        expect(flagFor(hb, '25', null)).toBe('HH');
    });

    test('no flag without something to compare against', () => {
        expect(flagFor(hb, '13', null)).toBeNull();
        expect(flagFor(hb, '', range)).toBeNull();
        expect(flagFor(hb, 'clotted', range)).toBeNull();
        expect(flagFor({ type: 'text' }, 'anything', null)).toBeNull();
    });

    test('choices outside the normal ones are abnormal', () => {
        const blood = { type: 'choice', choices: ['Absent', 'Present'], normalChoices: ['Absent'] };
        expect(flagFor(blood, 'Absent')).toBe('N');
        expect(flagFor(blood, 'Present')).toBe('A');
        expect(flagFor({ type: 'choice', choices: ['A', 'B'] }, 'B')).toBeNull();
    });
});

describe('bounds such as <5 and >1000', () => {
    const range = { low: 12, high: 15.5 };
    test('are read with or without a space, and with ≤ and ≥', () => {
        expect(parseMeasurement('<5')).toEqual({ num: 5, comparator: '<' });
        expect(parseMeasurement('> 1000')).toEqual({ num: 1000, comparator: '>' });
        expect(parseMeasurement('≤0,5')).toEqual({ num: 0.5, comparator: '<=' });
        expect(parseMeasurement('>=7')).toEqual({ num: 7, comparator: '>=' });
        expect(parseMeasurement('12')).toEqual({ num: 12, comparator: null });
        expect(parseMeasurement('<')).toBeNull();
        expect(parseMeasurement('<<5')).toBeNull();
        expect(parseMeasurement('about 5')).toBeNull();
    });

    test('are flagged only when every value they allow gets the same flag', () => {
        expect(flagFor(hb, '<12', range)).toBe('L');
        expect(flagFor(hb, '<=12', range)).toBeNull();
        expect(flagFor(hb, '<11.9', range)).toBe('L');
        expect(flagFor(hb, '<7', range)).toBe('LL');
        expect(flagFor(hb, '<14', range)).toBeNull();
        expect(flagFor(hb, '>15.5', range)).toBe('H');
        expect(flagFor(hb, '>=15.5', range)).toBeNull();
        expect(flagFor(hb, '>20', range)).toBe('HH');
        expect(flagFor(hb, '>13', range)).toBeNull();
    });

    test('are normal when the range has only the limit they fall within', () => {
        const upperOnly = { type: 'numeric' };
        expect(flagFor(upperOnly, '<5', { high: 10 })).toBe('N');
        expect(flagFor(upperOnly, '<10', { high: 10 })).toBe('N');
        expect(flagFor(upperOnly, '<=10', { high: 10 })).toBe('N');
        expect(flagFor(upperOnly, '>5', { high: 10 })).toBeNull();
        expect(flagFor({ type: 'numeric', criticalLow: 1 }, '<5', { high: 10 })).toBeNull();
        expect(flagFor(upperOnly, '>40', { low: 30 })).toBe('N');
    });
});

test('parseNumber accepts a decimal comma and nothing loose', () => {
    expect(parseNumber('12,5')).toBe(12.5);
    expect(parseNumber(' 7 ')).toBe(7);
    expect(parseNumber('.5')).toBe(0.5);
    expect(parseNumber('-1')).toBe(-1);
    expect(parseNumber('12a')).toBeNull();
    expect(parseNumber('<0.5')).toBeNull();
    expect(parseNumber('')).toBeNull();
});

test('rangeText', () => {
    expect(rangeText({ low: 12, high: 15.5 })).toBe('12–15.5');
    expect(rangeText({ high: 5 })).toBe('≤ 5');
    expect(rangeText({ low: 40 })).toBe('≥ 40');
    expect(rangeText({ text: 'Negative' })).toBe('Negative');
    expect(rangeText(null)).toBe('');
});
