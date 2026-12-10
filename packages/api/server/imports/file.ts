import Papa from 'papaparse';
import readExcelFile from 'read-excel-file/node';
import type { Cell } from '@scopex/shared/mapping';
import { fail } from './common.ts';

// Reads a stored import file into sheets of rows of cells, the way the
// browser reads it (packages/web/src/lib/importFile.js): cells stay text,
// numbers as the file stores them, date cells as Dates, CSV as UTF-8 or
// else Windows-1252. The server checks the header row matches what the
// browser mapped, so a difference between the two shows up as a refusal.

export const EXCEL = /\.xlsx$/i;
export const TEXT = /\.(csv|tsv|txt)$/i;

export const contentTypeFor = (fileName: string) => (EXCEL.test(fileName) ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8');

function decode(buffer: Buffer) {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
        return new TextDecoder('windows-1252').decode(buffer);
    }
}

const cellText = (v: unknown): Cell => {
    if (v == null) return '';
    if (v instanceof Date) return v;
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return String(v);
};

export interface Sheet {
    name: string;
    rows: Cell[][];
}

export async function readSheets(buffer: Buffer, fileName: string): Promise<Sheet[]> {
    if (EXCEL.test(fileName)) {
        let all: { sheet: string; data: unknown[][] }[];
        try {
            all = (await readExcelFile(buffer, { trim: false, parseNumber: (s: string) => s } as never)) as never;
        } catch {
            throw fail('unreadable', 'The file couldn’t be read as an Excel workbook');
        }
        return all.map(({ sheet, data }) => ({ name: sheet, rows: data.map((row) => row.map(cellText)) }));
    }
    if (!TEXT.test(fileName)) throw fail('unsupported', 'Only CSV and Excel (.xlsx) files can be imported');
    const parsed = Papa.parse<string[]>(decode(buffer), { dynamicTyping: false, skipEmptyLines: false });
    return [{ name: fileName, rows: parsed.data.map((row) => row.map(cellText)) }];
}

export async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
    const parts: Buffer[] = [];
    for await (const part of stream) parts.push(Buffer.isBuffer(part) ? part : Buffer.from(part as string));
    return Buffer.concat(parts);
}
