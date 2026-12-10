import Papa from 'papaparse';
import { isoDay } from '@scopex/shared/mapping';

// Turning a sheet and a column mapping into the items the import API takes:
// the mapping itself lives in the shared package, so the server reads a
// stored file (historical records) exactly as the browser previews it.
export { CHUNK, FIELDS, LONG_ONLY, MAX_ROWS, applySaved, buildItems, chunks, columnNames, dataRows, guessMapping, mappingProblems } from '@scopex/shared/mapping';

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
