// Code 128 barcode encoder (ISO/IEC 15417), no dependencies.
//
// Specimen barcodes are digits, so they use code set C (two digits per
// symbol); an odd trailing digit switches to set B. Anything else is encoded
// in set B (printable ASCII).

// Bar/space widths for symbol values 0–106, in modules. Each symbol is
// 6 elements (bar, space, bar, space, bar, space) totalling 11 modules;
// 106 is the stop pattern, 7 elements and 13 modules.
export const PATTERNS = [
    '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
    '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
    '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
    '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
    '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
    '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
    '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
    '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
    '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
    '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
    '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const START_B = 104;
const START_C = 105;
const CODE_B = 100;
const STOP = 106;

// Symbol values for `text`, including start, check symbol and stop.
export function encode(text) {
    const value = String(text);
    if (!value) throw new Error('Nothing to encode');
    const symbols = [];

    if (/^\d{2,}$/.test(value)) {
        symbols.push(START_C);
        const even = value.length - (value.length % 2);
        for (let i = 0; i < even; i += 2) symbols.push(Number(value.slice(i, i + 2)));
        if (even < value.length) symbols.push(CODE_B, value.charCodeAt(even) - 32);
    } else {
        symbols.push(START_B);
        for (const ch of value) {
            const code = ch.charCodeAt(0);
            if (code < 32 || code > 126) throw new Error(`Character not supported in a barcode: ${JSON.stringify(ch)}`);
            symbols.push(code - 32);
        }
    }

    const check = symbols.reduce((sum, v, i) => sum + v * (i === 0 ? 1 : i), 0) % 103;
    return [...symbols, check, STOP];
}

// Bars as {x, w} in modules, plus the total width including a 10-module
// quiet zone on each side, ready to draw as SVG rectangles.
export function bars(text, quiet = 10) {
    const result = [];
    let x = quiet;
    for (const value of encode(text)) {
        const widths = PATTERNS[value];
        for (let i = 0; i < widths.length; i++) {
            const w = Number(widths[i]);
            if (i % 2 === 0) result.push({ x, w });
            x += w;
        }
    }
    return { bars: result, width: x + quiet };
}
