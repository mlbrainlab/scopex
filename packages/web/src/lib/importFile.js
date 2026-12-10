import Papa from 'papaparse';

// Reads a file chosen for import into sheets of rows of cells. Cells stay as
// text: nothing is turned into a number, so IDs keep their leading zeros and
// results keep their exact digits. A spreadsheet's date cells stay Date
// objects until the person importing picks the date format.

export class ImportFileError extends Error {
    constructor(code) {
        super(code);
        this.code = code;
    }
}

const EXCEL = /\.xlsx$/i;
const TEXT = /\.(csv|tsv|txt)$/i;

// UTF-8 if it is valid UTF-8 (a byte-order mark is dropped), else the
// Windows encoding older spreadsheet programs write.
function decode(buffer) {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
        return new TextDecoder('windows-1252').decode(buffer);
    }
}

const cellText = (v) => {
    if (v == null) return '';
    if (v instanceof Date) return v;
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return String(v);
};

// The browser's sha256 of the file, recorded with the import. Plain-http
// addresses other than localhost have no crypto.subtle; then there is none.
export async function sha256(buffer) {
    if (!globalThis.crypto?.subtle) return '';
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function readImportFile(file) {
    if (!EXCEL.test(file.name) && !TEXT.test(file.name)) throw new ImportFileError('unsupported');
    const buffer = await file.arrayBuffer();
    let sheets;
    if (EXCEL.test(file.name)) {
        const { default: readExcelFile } = await import('read-excel-file/browser');
        let all;
        try {
            // No worker (the app's security policy allows no blob: workers),
            // numbers as the text the file stores, cells untrimmed.
            all = await readExcelFile(buffer, { worker: false, trim: false, parseNumber: (s) => s });
        } catch {
            throw new ImportFileError('unreadable');
        }
        sheets = all.map(({ sheet, data }) => ({ name: sheet, rows: data.map((row) => row.map(cellText)) }));
    } else {
        const parsed = Papa.parse(decode(buffer), { dynamicTyping: false, skipEmptyLines: false });
        sheets = [{ name: file.name, rows: parsed.data.map((row) => row.map(cellText)) }];
    }
    return { name: file.name, size: file.size, sha256: await sha256(buffer), sheets };
}

// A date cell as YYYY-MM-DD. Spreadsheet dates are read as midnight UTC, so
// UTC parts give the day the cell shows in every timezone.
export const isoDay = (d) => `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
