// Matching codes from files and messages to the catalogue. Codes are compared
// without regard to case or surrounding space.

export const norm = (code: unknown): string => String(code ?? '').trim().toLowerCase();

// Units compare after Unicode compatibility folding (the micro sign µ and the
// Greek mu μ are the same), without spaces and case: "µmol/L" = "μmol/l".
// Powers of ten are written many ways, and analyzers that send plain ASCII
// can't write ×10⁹/L: "×10⁹/L", "x10^9/L", "10*9/L" and "10^9/L" are the same.
export const normUnit = (unit: unknown): string =>
    String(unit ?? '')
        .normalize('NFKC')
        .replace(/\s+/g, '')
        .toLowerCase()
        .replace(/^[x×*]?10(?:\^|\*\*|\*|e)?(\d{1,2})(?=\/)/, '10^$1');

export const sameUnit = (a: unknown, b: unknown): boolean => normUnit(a) === normUnit(b);

interface Analyte {
    key: string;
    label: string;
    type?: string | null;
    unit?: string | null;
    loinc?: string | null;
    codes?: string[] | null;
    active?: boolean | null;
}
interface Panel {
    code: string;
    codes?: string[] | null;
    analytes: Analyte[];
}

export function findPanel<P extends Panel>(panels: readonly P[], code: unknown): P | null {
    const c = norm(code);
    if (!c) return null;
    return panels.find((p) => norm(p.code) === c) ?? panels.find((p) => (p.codes ?? []).some((x) => norm(x) === c)) ?? null;
}

export type AnalyteMatch<P extends Panel> = { panel: P; analyte: P['analytes'][number] } | { ambiguous: string[] } | null;

// The analyte a code names among some panels (an order's tests): by key, then
// by other code, then by LOINC. A code that fits analytes in two of the
// panels at the same step is ambiguous, and is never guessed.
export function findAnalyte<P extends Panel>(panels: readonly P[], code: unknown): AnalyteMatch<P> {
    const c = norm(code);
    if (!c) return null;
    const steps: ((a: Analyte) => boolean)[] = [(a) => norm(a.key) === c, (a) => (a.codes ?? []).some((x) => norm(x) === c), (a) => norm(a.loinc) === c];
    for (const fits of steps) {
        const hits = panels.flatMap((panel) => panel.analytes.filter((a) => a.active !== false && fits(a)).map((analyte) => ({ panel, analyte })));
        if (hits.length === 1) return hits[0]!;
        if (hits.length > 1) return { ambiguous: [...new Set(hits.map((h) => h.panel.code))] };
    }
    return null;
}
