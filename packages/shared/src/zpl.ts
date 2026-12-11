// Specimen labels in ZPL II, for Zebra-compatible label printers reached
// through the lab bridge. The same content as the browser labels: patient,
// identifiers, a Code 128 barcode of the specimen's digits, and the options
// in Settings → Labels. Nothing here leaves the lab network: label content is
// never sent to an outside renderer.

export const DPI = [203, 300] as const;
export type Dpi = (typeof DPI)[number];

// Printheads are 8 dots/mm (203 dpi) or 12 dots/mm (300 dpi).
export const dotsPerMm = (dpi: Dpi) => (dpi === 300 ? 12 : 8);

// The narrowest bar the printer prints, in dots. One dot (0.125 mm at
// 203 dpi) is too thin for most scanners to read off a tube.
export const MIN_MODULE = 2;
// ^BY takes 1 to 10.
const MAX_MODULE = 10;

export interface LabelLayout {
    widthMm: number;
    heightMm: number;
    showDob: boolean;
    showPanels: boolean;
    showCollected: boolean;
}

// One label's content, already formatted for printing (dates in the lab's
// timezone, the patient's name as the lab writes it).
export interface LabelData {
    barcode: string;
    name: string;
    mrn: string;
    dob: string;
    sex: string;
    urgent: boolean;
    panels: string[];
    container: string;
    // Empty: not collected yet, so a line to write the time on.
    collected: string;
}

// Code 128 width in modules, quiet zones included: start C, a symbol per two
// digits (an odd last digit switches to set B: two symbols), check, stop.
export function barcodeModules(digits: string): number {
    const pairs = Math.floor(digits.length / 2);
    const odd = digits.length % 2;
    return (1 + pairs + odd * 2 + 1) * 11 + 13 + 20;
}

// The bar width in dots for this barcode on this label, or 0 when it doesn't fit.
export function moduleWidth(layout: Pick<LabelLayout, 'widthMm'>, dpi: Dpi, digits: string): number {
    const width = Math.round(layout.widthMm * dotsPerMm(dpi));
    const module = Math.min(MAX_MODULE, Math.floor(width / barcodeModules(digits)));
    return module >= MIN_MODULE ? module : 0;
}

// Field data for ^BC in its default mode: start set C, two digits per
// symbol; an odd last digit after a switch to set B (>6).
export function code128Data(digits: string): string {
    if (!/^\d+$/.test(digits)) throw new Error('Specimen barcodes are digits');
    const even = digits.length - (digits.length % 2);
    return `>;${digits.slice(0, even)}${even < digits.length ? `>6${digits.slice(even)}` : ''}`;
}

// Text for a field read with ^FH: the characters ZPL treats as commands (^
// and ~), the hex indicator (_) and the backslash become _XX, so a name can
// never end the field or start a command. Line breaks become spaces; other
// control characters go. Everything else is sent as UTF-8 (^CI28).
export function zplText(text: string): string {
    let out = '';
    for (const ch of String(text ?? '').replace(/[\r\n\t]+/g, ' ')) {
        const code = ch.codePointAt(0)!;
        if (code < 0x20 || (code >= 0x7f && code < 0xa0)) continue;
        out += '^~_\\'.includes(ch) ? `_${code.toString(16).toUpperCase().padStart(2, '0')}` : ch;
    }
    return out;
}

// Cuts text to about what fits on one line at this font height (font 0
// averages a little over half its height per character).
function fit(text: string, widthDots: number, fontDots: number): string {
    const max = Math.max(1, Math.floor(widthDots / (fontDots * 0.55)));
    const chars = Array.from(text.trim());
    return chars.length <= max ? chars.join('') : chars.slice(0, max).join('').trimEnd();
}

// 261208004201 → 261208-0042 · 01, as on the browser labels.
export function printedBarcode(barcode: string): string {
    const m = /^(\d{6})(\d+)(\d{2})$/.exec(barcode);
    return m ? `${m[1]}-${m[2]} · ${m[3]}` : barcode;
}

// One ^XA…^XZ block per label.
export function labelZpl(layout: LabelLayout, dpi: Dpi, labels: LabelData[]): string {
    const d = dotsPerMm(dpi);
    const width = Math.round(layout.widthMm * d);
    const height = Math.round(layout.heightMm * d);
    const margin = Math.round(1.5 * d);
    const inner = width - 2 * margin;
    const usable = height - 2 * margin;
    // Rows top to bottom, as parts of the usable height, with gaps between.
    const rows = { name: 0.15, info: 0.12, barcode: 0.34, code: 0.12, small: 0.1 };
    const gap = Math.round(usable * 0.0425);
    const h = (part: number) => Math.max(10, Math.round(usable * part));

    return labels
        .map((label) => {
            const module = moduleWidth(layout, dpi, label.barcode);
            if (!module) throw new Error('The barcode doesn’t fit on this label');
            const out: string[] = ['^XA', '^CI28', `^PW${width}`, `^LL${height}`, '^LH0,0'];
            let y = margin;
            const text = (value: string, part: number) => {
                const size = h(part);
                out.push(`^FO${margin},${y}^A0N,${size},${size}^FH^FD${zplText(fit(value, inner, size))}^FS`);
                y += size + gap;
            };

            text(label.name, rows.name);
            // URGENT first, so it is never the part cut off.
            text([label.urgent ? 'URGENT' : '', label.mrn, layout.showDob ? label.dob : '', label.sex].filter(Boolean).join('  '), rows.info);

            const barHeight = h(rows.barcode);
            const barWidth = (barcodeModules(label.barcode) - 20) * module;
            out.push(`^FO${Math.max(0, Math.round((width - barWidth) / 2))},${y}^BY${module}^BCN,${barHeight},N,N,N^FD${code128Data(label.barcode)}^FS`);
            y += barHeight + gap;

            text([printedBarcode(label.barcode), layout.showPanels ? label.panels.join(' ') : ''].filter(Boolean).join('  '), rows.code);
            // The collection time first: a long container name is what gets cut.
            text([layout.showCollected ? label.collected || 'Coll. ____:____' : '', label.container].filter(Boolean).join('  '), rows.small);

            out.push('^PQ1', '^XZ');
            return out.join('\n');
        })
        .join('\n');
}
