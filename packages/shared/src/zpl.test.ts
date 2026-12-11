import { describe, expect, test } from 'vitest';
import { barcodeModules, code128Data, labelZpl, moduleWidth, zplText, type LabelData, type LabelLayout } from './zpl.ts';

const layout: LabelLayout = { widthMm: 50, heightMm: 25, showDob: true, showPanels: true, showCollected: true };
const label: LabelData = {
    barcode: '261211000101',
    name: 'SAMPLE, Ada',
    mrn: 'MRN-001',
    dob: '03 Mar 1975',
    sex: 'F',
    urgent: false,
    panels: ['CBC', 'LFT'],
    container: 'EDTA tube (lavender)',
    collected: '11 Dec 09:30',
};

describe('ZPL labels', () => {
    test('label size in dots at 203 and 300 dpi', () => {
        expect(labelZpl(layout, 203, [label])).toMatch(/\^PW400\n\^LL200\n/);
        expect(labelZpl(layout, 300, [label])).toMatch(/\^PW600\n\^LL300\n/);
    });

    test('one ^XA…^XZ block per label, UTF-8', () => {
        const zpl = labelZpl(layout, 203, [label, { ...label, barcode: '261211000102' }]);
        expect(zpl.match(/\^XA/g)).toHaveLength(2);
        expect(zpl.match(/\^XZ/g)).toHaveLength(2);
        expect(zpl.match(/\^CI28/g)).toHaveLength(2);
    });

    test('Code 128 set C: two digits per symbol; an odd last digit in set B', () => {
        expect(code128Data('261211000101')).toBe('>;261211000101');
        expect(code128Data('2612110001012')).toBe('>;261211000101>62');
        expect(() => code128Data('26-12')).toThrow();
        expect(barcodeModules('261211000101')).toBe(121);
        expect(labelZpl(layout, 203, [label])).toContain('^BY3^BCN,');
        expect(labelZpl(layout, 203, [label])).toContain('^FD>;261211000101^FS');
    });

    test('a barcode that would need bars thinner than two dots doesn’t fit', () => {
        expect(moduleWidth({ widthMm: 50 }, 203, '261211000101')).toBe(3);
        expect(moduleWidth({ widthMm: 30 }, 203, '261211000101')).toBe(0);
        expect(moduleWidth({ widthMm: 30 }, 300, '261211000101')).toBe(2);
        expect(() => labelZpl({ ...layout, widthMm: 25 }, 203, [label])).toThrow(/doesn’t fit/);
    });

    test('fields follow the label settings', () => {
        const all = labelZpl(layout, 203, [label]);
        expect(all).toContain('03 Mar 1975');
        expect(all).toContain('CBC LFT');
        expect(all).toContain('11 Dec 09:30');
        expect(all).toContain('261211-0001 · 01');
        const none = labelZpl({ ...layout, showDob: false, showPanels: false, showCollected: false }, 203, [label]);
        expect(none).not.toContain('1975');
        expect(none).not.toContain('CBC');
        expect(none).not.toContain('09:30');
        expect(none).toContain('EDTA');
        expect(labelZpl(layout, 203, [{ ...label, collected: '' }])).toContain('Coll. ____:____'.replace(/_/g, '_5F'));
        expect(labelZpl(layout, 203, [{ ...label, urgent: true }])).toContain('URGENT');
    });

    test('names can’t inject commands', () => {
        expect(zplText('A^XZ~JA_b\\c')).toBe('A_5EXZ_7EJA_5Fb_5Cc');
        expect(zplText('Line\r\nbreak\u0007')).toBe('Line break');
        expect(zplText('Zoë')).toBe('Zoë');
        const zpl = labelZpl(layout, 203, [{ ...label, name: 'EVIL^XZ^XA^FO0,0^FDx~JA', mrn: '^XZ' }]);
        expect(zpl.match(/\^XA/g)).toHaveLength(1);
        expect(zpl.match(/\^XZ/g)).toHaveLength(1);
        expect(zpl).not.toContain('~');
    });

    test('long names are cut to the label width', () => {
        const zpl = labelZpl(layout, 203, [{ ...label, name: 'X'.repeat(200) }]);
        const field = /\^FD(X+)\^FS/.exec(zpl)![1]!;
        expect(field.length).toBeLessThan(40);
    });
});
