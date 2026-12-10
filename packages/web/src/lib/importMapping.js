import Papa from 'papaparse';
import { formatDate } from '@scopex/shared/cells';
import { isoDay } from './importFile';

// Turning a sheet and a column mapping into the items the import API takes.

export const MAX_ROWS = 10_000;
export const CHUNK = 200;

export const FIELDS = {
    results: ['accession', 'panel', 'code', 'value', 'unit', 'mrn', 'familyName', 'givenName', 'dob'],
    orders: ['mrn', 'familyName', 'givenName', 'dob', 'sex', 'phone', 'panels', 'priority', 'clinician', 'notes', 'externalId'],
};
// Fields only the long results layout uses.
export const LONG_ONLY = ['code', 'value', 'unit'];

// What the API accepts per cell; longer cells are refused here, row by row,
// rather than failing a whole chunk.
const LIMITS = { accession: 60, panel: 40, code: 80, value: 5000, unit: 30, mrn: 40, familyName: 100, givenName: 100, dob: 20, sex: 20, phone: 40, panels: 500, priority: 20, clinician: 120, notes: 2000, externalId: 80 };

const squash = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const GUESSES = {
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
    externalId: ['orderid', 'externalid', 'ordernumber', 'requestid', 'oldorderid', 'externalorderid'],
};

// Unique column names: blank headers become "Column 3", repeats get "(2)".
export function columnNames(headerRow) {
    const seen = new Map();
    return headerRow.map((h, i) => {
        const base = String(h instanceof Date ? isoDay(h) : (h ?? '')).trim() || `Column ${i + 1}`;
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        return n === 1 ? base : `${base} (${n})`;
    });
}

// A starting mapping from the column names: known names map to fields; in
// the wide results layout, columns named like a catalogue result are results.
export function guessMapping(columns, kind, layout, panels = []) {
    const fields = FIELDS[kind].filter((f) => kind !== 'results' || layout === 'long' || !LONG_ONLY.includes(f));
    const codes = new Set(panels.flatMap((p) => p.analytes.flatMap((a) => [a.key, a.loinc, ...(a.codes ?? [])])).filter(Boolean).map(squash));
    const used = new Set();
    return columns.map((c) => {
        const s = squash(c);
        const field = fields.find((f) => !used.has(f) && GUESSES[f].includes(s));
        if (field) {
            used.add(field);
            return field;
        }
        return kind === 'results' && layout === 'wide' && codes.has(s) ? 'result' : 'ignore';
    });
}

// A saved mapping applied to this file's columns, by name.
export function applySaved(columns, saved) {
    const byName = new Map((saved.columns ?? []).map((c) => [c.column, c.field]));
    return columns.map((c) => byName.get(c) ?? 'ignore');
}

// What is missing before a preview can run.
export function mappingProblems(kind, layout, mapping) {
    const has = (f) => mapping.includes(f);
    const need = kind === 'orders' ? ['familyName', 'panels'] : layout === 'long' ? ['accession', 'code', 'value'] : ['accession'];
    const missing = need.filter((f) => !has(f));
    const noResults = kind === 'results' && layout === 'wide' && !has('result');
    return { missing, noResults, ok: !missing.length && !noResults };
}

// Data rows below the header row, with their numbers as the spreadsheet
// shows them, leaving out empty rows.
export function dataRows(rows, headerRow) {
    const out = [];
    for (let i = headerRow; i < rows.length; i += 1) {
        const cells = rows[i];
        if (cells.some((c) => (c instanceof Date ? true : String(c).trim() !== ''))) out.push({ n: i + 1, cells });
    }
    return out;
}

const text = (cell, dateFormat) => (cell instanceof Date ? formatDate(isoDay(cell), dateFormat) : String(cell ?? ''));

// Items for the API, and rows refused before sending (cells too long, too
// many rows in one group). Long layout: all rows for one order and test make
// one item, wherever they are in the file, so each test is saved once.
// panel: the test every row is for, when the file has no test column.
export function buildItems({ kind, layout, columns, mapping, rows, dateFormat, panel = '' }) {
    const refused = [];
    const pick = (cells, field) => {
        const i = mapping.indexOf(field);
        if (field === 'panel' && i < 0) return panel;
        return i < 0 ? '' : text(cells[i], dateFormat);
    };
    const tooLong = (record) => Object.entries(record).find(([f, v]) => LIMITS[f] && v.length > LIMITS[f])?.[0];
    const patientOf = (cells) => Object.fromEntries(['mrn', 'familyName', 'givenName', 'dob'].map((f) => [f, pick(cells, f)]).filter(([, v]) => v.trim()));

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

    if (layout === 'wide') {
        const items = [];
        for (const { n, cells } of rows) {
            const results = mapping.flatMap((f, i) => (f === 'result' ? [{ row: n, code: columns[i], value: text(cells[i], dateFormat), unit: '' }] : []));
            const head = { accession: pick(cells, 'accession'), panel: pick(cells, 'panel'), ...patientOf(cells) };
            const long = tooLong(head) ?? (results.some((r) => r.value.length > LIMITS.value) ? 'value' : null);
            if (long) refused.push({ rows: [n], status: 'error', code: 'too_long', field: long });
            else items.push({ rows: [n], accession: head.accession, panel: head.panel, patient: patientOf(cells), results: results.filter((r) => r.value.trim()) });
        }
        return { items: items.map(noEmptyResults), refused };
    }

    const groups = new Map();
    for (const { n, cells } of rows) {
        const accession = pick(cells, 'accession').trim();
        const panel = pick(cells, 'panel').trim();
        const result = { row: n, code: pick(cells, 'code'), value: pick(cells, 'value'), unit: pick(cells, 'unit') };
        const long = tooLong({ accession, panel, ...patientOf(cells), code: result.code, value: result.value, unit: result.unit });
        if (long) {
            refused.push({ rows: [n], status: 'error', code: 'too_long', field: long });
            continue;
        }
        const key = `${accession.toLowerCase()}|${panel.toLowerCase()}`;
        const group = groups.get(key) ?? { rows: [], accession, panel, patient: patientOf(cells), results: [] };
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

// The API wants at least one result per item; a row without any is sent with
// a blank one so the server reports it, rather than vanishing here.
const noEmptyResults = (item) => (item.results.length ? item : { ...item, results: [{ row: item.rows[0], code: '-', value: '', unit: '' }] });

export const chunks = (list, size = CHUNK) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

// A spreadsheet program runs a cell that starts with =, +, - or @ as a
// formula; such cells are written with a leading apostrophe.
const safeCell = (v) => {
    const s = v instanceof Date ? isoDay(v) : String(v ?? '');
    return /^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-\d+([.,]\d+)?$/.test(s)) ? `'${s}` : s;
};

// The rows that weren't imported, as they were in the file, with the reason,
// for fixing and importing again. Built in the browser and never stored.
export function problemCsv(columns, rows, outcomes, describe) {
    const byNumber = new Map(rows.map((r) => [r.n, r.cells]));
    const lines = [];
    for (const o of outcomes) {
        if (o.status === 'imported') continue;
        for (const n of o.rows) lines.push([n, describe(o), ...(byNumber.get(n) ?? []).map(safeCell)]);
    }
    return Papa.unparse({ fields: ['Row', 'Reason', ...columns.map(safeCell)], data: lines });
}
