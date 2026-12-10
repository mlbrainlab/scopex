import { formatDate, type DateFormat } from './cells.ts';

// Turning a sheet and a column mapping into the items the import API takes.
// The browser uses this to preview a file; for historical records the
// server runs it again on the file it stored, so both read it the same way.

export const MAX_ROWS = 10_000;
export const CHUNK = 200;

export type Kind = 'results' | 'orders' | 'historical';
export type Layout = 'wide' | 'long';
export type Cell = string | Date | null | undefined;
export interface DataRow {
    n: number;
    cells: Cell[];
}

export const FIELDS: Record<Kind, string[]> = {
    results: ['accession', 'panel', 'code', 'value', 'unit', 'mrn', 'familyName', 'givenName', 'dob'],
    orders: ['mrn', 'familyName', 'givenName', 'dob', 'sex', 'phone', 'panels', 'priority', 'clinician', 'notes', 'externalId'],
    historical: ['externalId', 'mrn', 'familyName', 'givenName', 'dob', 'sex', 'collected', 'released', 'verifier', 'panel', 'code', 'value', 'unit', 'range', 'flag'],
};
// Fields only the long layout uses: in the wide layout each result has its own column.
export const LONG_ONLY = ['code', 'value', 'unit', 'range', 'flag'];

// What the API accepts per cell; longer cells are refused here, row by row,
// rather than failing a whole chunk.
export const LIMITS: Record<string, number> = {
    accession: 60,
    panel: 40,
    code: 80,
    value: 5000,
    unit: 30,
    mrn: 40,
    familyName: 100,
    givenName: 100,
    dob: 20,
    sex: 20,
    phone: 40,
    panels: 500,
    priority: 20,
    clinician: 120,
    notes: 2000,
    externalId: 80,
    collected: 40,
    released: 40,
    verifier: 120,
    range: 60,
    flag: 10,
};

const squash = (s: unknown) =>
    String(s ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
const GUESSES: Record<string, string[]> = {
    accession: ['accession', 'accessionno', 'accessionnumber', 'barcode', 'sampleid', 'sample', 'samplenumber', 'specimenid', 'specimen', 'labid', 'labno'],
    panel: ['test', 'testcode', 'panel', 'panelcode'],
    code: ['resultcode', 'analyte', 'analytecode', 'parameter', 'item', 'code', 'testitem', 'loinc', 'loinccode', 'obx3', 'observationcode'],
    value: ['value', 'result', 'resultvalue'],
    unit: ['unit', 'units'],
    mrn: ['mrn', 'patientid', 'medicalrecordnumber', 'hospitalnumber', 'patientnumber'],
    familyName: ['familyname', 'surname', 'lastname'],
    givenName: ['givenname', 'firstname', 'forename'],
    dob: ['dob', 'dateofbirth', 'birthdate', 'birthday'],
    sex: ['sex', 'gender'],
    phone: ['phone', 'telephone', 'mobile', 'phonenumber'],
    panels: ['tests', 'panels', 'testcodes', 'test', 'panel'],
    priority: ['priority', 'urgency'],
    clinician: ['clinician', 'doctor', 'physician', 'requestedby', 'orderedby'],
    notes: ['notes', 'note', 'comments', 'comment'],
    externalId: ['orderid', 'externalid', 'ordernumber', 'requestid', 'oldorderid', 'externalorderid', 'oldaccession'],
    collected: ['collected', 'collectiondate', 'collectedat', 'collectedon', 'datecollected', 'sampledate', 'date'],
    released: ['released', 'releasedate', 'releasedat', 'reportdate', 'verifieddate', 'resultdate', 'validated'],
    verifier: ['verifier', 'verifiedby', 'validatedby', 'releasedby', 'authorisedby', 'authorizedby'],
    range: ['range', 'referencerange', 'refrange', 'normalrange', 'reference'],
    flag: ['flag', 'abnormalflag', 'abnormal'],
};

// A date cell as YYYY-MM-DD. Spreadsheet dates are read as midnight UTC, so
// UTC parts give the day the cell shows in every timezone.
export const isoDay = (d: Date) => `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

// Unique column names: blank headers become "Column 3", repeats get "(2)".
export function columnNames(headerRow: Cell[]): string[] {
    const seen = new Map<string, number>();
    return headerRow.map((h, i) => {
        const base = String(h instanceof Date ? isoDay(h) : (h ?? '')).trim() || `Column ${i + 1}`;
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        return n === 1 ? base : `${base} (${n})`;
    });
}

const fieldsFor = (kind: Kind, layout: Layout) => FIELDS[kind].filter((f) => kind === 'orders' || layout === 'long' || !LONG_ONLY.includes(f));

interface PanelLike {
    analytes: { key: string; loinc?: string | null; codes?: string[] | null }[];
}

// A starting mapping from the column names: known names map to fields; in
// the wide layout, columns named like a catalogue result are results.
export function guessMapping(columns: string[], kind: Kind, layout: Layout, panels: PanelLike[] = []): string[] {
    const fields = fieldsFor(kind, layout);
    const codes = new Set(
        panels
            .flatMap((p) => p.analytes.flatMap((a) => [a.key, a.loinc, ...(a.codes ?? [])]))
            .filter(Boolean)
            .map(squash),
    );
    const used = new Set<string>();
    return columns.map((c) => {
        const s = squash(c);
        const field = fields.find((f) => !used.has(f) && GUESSES[f]!.includes(s));
        if (field) {
            used.add(field);
            return field;
        }
        return kind !== 'orders' && layout === 'wide' && codes.has(s) ? 'result' : 'ignore';
    });
}

// A saved mapping applied to this file's columns, by name.
export function applySaved(columns: string[], saved: { columns?: { column: string; field: string }[] }): string[] {
    const byName = new Map((saved.columns ?? []).map((c) => [c.column, c.field]));
    return columns.map((c) => byName.get(c) ?? 'ignore');
}

// What is missing before a preview can run.
export function mappingProblems(kind: Kind, layout: Layout, mapping: string[]) {
    const has = (f: string) => mapping.includes(f);
    const long = layout === 'long' ? ['code', 'value'] : [];
    const need = kind === 'orders' ? ['familyName', 'panels'] : kind === 'historical' ? ['externalId', 'mrn', 'collected', ...long] : ['accession', ...long];
    const missing = need.filter((f) => !has(f));
    const noResults = kind !== 'orders' && layout === 'wide' && !has('result');
    return { missing, noResults, ok: !missing.length && !noResults };
}

// Data rows below the header row, with their numbers as the spreadsheet
// shows them, leaving out empty rows.
export function dataRows(rows: Cell[][], headerRow: number): DataRow[] {
    const out: DataRow[] = [];
    for (let i = headerRow; i < rows.length; i += 1) {
        const cells = rows[i]!;
        if (cells.some((c) => (c instanceof Date ? true : String(c ?? '').trim() !== ''))) out.push({ n: i + 1, cells });
    }
    return out;
}

const text = (cell: Cell, dateFormat: DateFormat) => (cell instanceof Date ? formatDate(isoDay(cell), dateFormat) : String(cell ?? ''));

export interface Refusal {
    rows: number[];
    status: 'error';
    code: 'too_long' | 'group_too_big' | 'group_differs';
    field?: string;
}
type Result = { row: number; code: string; value: string; unit: string; panel?: string; range?: string; flag?: string };
// The API wants at least one result per item; a row without any is sent with
// a blank one so the server reports it, rather than vanishing here.
const noEmptyResults = <T extends { rows: number[]; results: Result[] }>(item: T): T => (item.results.length ? item : { ...item, results: [{ row: item.rows[0]!, code: '-', value: '', unit: '' }] });

export interface BuildInput {
    kind: Kind;
    layout: Layout;
    columns: string[];
    mapping: string[];
    rows: DataRow[];
    dateFormat: DateFormat;
    // The test every row is for, when the file has no test column.
    panel?: string;
}

// Items for the API, and rows refused before sending (cells too long, too
// many rows in one group). Long layout: all rows for one order and test make
// one item, wherever they are in the file, so each test is saved once.
// Historical records: all rows with one old order ID make one item.
export function buildItems({ kind, layout, columns, mapping, rows, dateFormat, panel = '' }: BuildInput): { items: Record<string, any>[]; refused: Refusal[] } {
    const refused: Refusal[] = [];
    const pick = (cells: Cell[], field: string) => {
        const i = mapping.indexOf(field);
        if (field === 'panel' && i < 0) return panel;
        return i < 0 ? '' : text(cells[i], dateFormat);
    };
    const tooLong = (record: Record<string, string>) => Object.entries(record).find(([f, v]) => LIMITS[f] && v.length > LIMITS[f]!)?.[0];
    const patientOf = (cells: Cell[]) => Object.fromEntries(['mrn', 'familyName', 'givenName', 'dob'].map((f) => [f, pick(cells, f)]).filter(([, v]) => v!.trim()));
    const wideResults = (n: number, cells: Cell[]): Result[] => mapping.flatMap((f, i) => (f === 'result' ? [{ row: n, code: columns[i]!, value: text(cells[i], dateFormat), unit: '' }] : []));

    if (kind === 'orders') {
        const items = [];
        for (const { n, cells } of rows) {
            const item = Object.fromEntries(FIELDS.orders.map((f) => [f, pick(cells, f)]));
            const long = tooLong(item);
            if (long) refused.push({ rows: [n], status: 'error', code: 'too_long', field: long });
            else items.push({ rows: [n], ...item });
        }
        return { items, refused };
    }

    if (kind === 'historical') {
        const HEAD = ['externalId', 'mrn', 'familyName', 'givenName', 'dob', 'sex', 'collected', 'released', 'verifier'];
        const groups = new Map<string, { rows: number[]; head: Record<string, string>; results: Result[]; differs: boolean }>();
        for (const { n, cells } of rows) {
            const head = Object.fromEntries(HEAD.map((f) => [f, pick(cells, f).trim()]));
            const rowPanel = pick(cells, 'panel').trim();
            const results: Result[] =
                layout === 'wide'
                    ? wideResults(n, cells).map((r) => ({ ...r, panel: rowPanel }))
                    : [{ row: n, panel: rowPanel, code: pick(cells, 'code'), value: pick(cells, 'value'), unit: pick(cells, 'unit'), range: pick(cells, 'range'), flag: pick(cells, 'flag') }];
            const long = tooLong({ ...head, panel: rowPanel }) ?? results.flatMap((r) => tooLong({ code: r.code, value: r.value, unit: r.unit, range: r.range ?? '', flag: r.flag ?? '' }) ?? [])[0];
            if (long) {
                refused.push({ rows: [n], status: 'error', code: 'too_long', field: long });
                continue;
            }
            // Rows without an old order ID can't be grouped: each stands alone, and the server refuses it.
            const key = head.externalId ? `id:${head.externalId}` : `row:${n}`;
            const group = groups.get(key);
            if (!group) groups.set(key, { rows: [n], head, results: results.filter((r) => r.code.trim() && r.value.trim()), differs: false });
            else {
                group.rows.push(n);
                group.results.push(...results.filter((r) => r.code.trim() && r.value.trim()));
                // One order has one patient and one set of dates.
                if (HEAD.some((f) => head[f] && group.head[f] && head[f] !== group.head[f])) group.differs = true;
                for (const f of HEAD) group.head[f] ||= head[f]!;
            }
        }
        const items = [];
        for (const g of groups.values()) {
            if (g.differs) refused.push({ rows: g.rows, status: 'error', code: 'group_differs' });
            else if (g.rows.length > 1000 || g.results.length > 300) refused.push({ rows: g.rows, status: 'error', code: 'group_too_big' });
            else items.push(noEmptyResults({ rows: g.rows, ...g.head, results: g.results }));
        }
        return { items, refused };
    }

    if (layout === 'wide') {
        const items = [];
        for (const { n, cells } of rows) {
            const results = wideResults(n, cells);
            const head = { accession: pick(cells, 'accession'), panel: pick(cells, 'panel'), ...patientOf(cells) };
            const long = tooLong(head) ?? (results.some((r) => r.value.length > LIMITS.value!) ? 'value' : null);
            if (long) refused.push({ rows: [n], status: 'error', code: 'too_long', field: long });
            else items.push(noEmptyResults({ rows: [n], accession: head.accession, panel: head.panel, patient: patientOf(cells), results: results.filter((r) => r.value.trim()) }));
        }
        return { items, refused };
    }

    const groups = new Map<string, { rows: number[]; accession: string; panel: string; patient: Record<string, string>; results: Result[] }>();
    for (const { n, cells } of rows) {
        const accession = pick(cells, 'accession').trim();
        const rowPanel = pick(cells, 'panel').trim();
        const result = { row: n, code: pick(cells, 'code'), value: pick(cells, 'value'), unit: pick(cells, 'unit') };
        const long = tooLong({ accession, panel: rowPanel, ...patientOf(cells), code: result.code, value: result.value, unit: result.unit });
        if (long) {
            refused.push({ rows: [n], status: 'error', code: 'too_long', field: long });
            continue;
        }
        const key = `${accession.toLowerCase()}|${rowPanel.toLowerCase()}`;
        const group = groups.get(key) ?? { rows: [] as number[], accession, panel: rowPanel, patient: patientOf(cells), results: [] as Result[] };
        group.rows.push(n);
        if (result.code.trim() && result.value.trim()) group.results.push(result);
        groups.set(key, group);
    }
    const items = [];
    for (const g of groups.values()) {
        if (g.rows.length > 1000 || g.results.length > 300) refused.push({ rows: g.rows, status: 'error', code: 'group_too_big' });
        else items.push(noEmptyResults(g));
    }
    return { items, refused };
}

export const chunks = <T>(list: T[], size = CHUNK): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
