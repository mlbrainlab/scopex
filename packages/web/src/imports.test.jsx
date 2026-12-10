import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import App from './App';
import { readImportFile } from './lib/importFile';
import { applySaved, buildItems, columnNames, dataRows, guessMapping, mappingProblems, problemCsv } from './lib/importMapping';

// Imports: reading files, mapping columns, and the wizard. All data is synthetic.
const auth = vi.hoisted(() => ({ session: null }));
vi.mock('./lib/auth', async (importOriginal) => {
    const real = await importOriginal();
    return { ...real, authClient: { useSession: () => ({ data: auth.session, isPending: false }), signIn: { email: vi.fn() }, signOut: vi.fn() } };
});

const api = vi.hoisted(() => ({}));
vi.mock('./lib/api', async (importOriginal) => {
    const real = await importOriginal();
    Object.assign(api, {
        fetchPanels: vi.fn(),
        fetchImportMappings: vi.fn(),
        saveImportMapping: vi.fn(),
        startImport: vi.fn(),
        previewImport: vi.fn(),
        commitImport: vi.fn(),
        finishImport: vi.fn(),
        uploadHistorical: vi.fn(),
        previewImportRange: vi.fn(),
        commitImportRange: vi.fn(),
    });
    return { ...real, ...api };
});

const cbc = { code: 'CBC', name: 'Blood Test', analytes: [{ key: 'Hemoglobin', codes: ['HGB'], loinc: '718-7' }, { key: 'MCV' }] };
const csvFile = (text, name = 'results.csv') => new File([text], name, { type: 'text/csv' });

describe('reading files', () => {
    test('CSV cells stay text: leading zeros, exact digits, exponent forms', async () => {
        const read = await readImportFile(csvFile('Accession,MRN,HGB\n261208-0001,000123,13.10\n2.61208E+11,007,1e3\n'));
        expect(read.sheets[0].rows).toEqual([
            ['Accession', 'MRN', 'HGB'],
            ['261208-0001', '000123', '13.10'],
            ['2.61208E+11', '007', '1e3'],
            [''],
        ]);
        expect(read.sha256).toMatch(/^([0-9a-f]{64})?$/);
    });

    test('reads Windows-encoded files from older spreadsheet programs', async () => {
        const bytes = new Uint8Array([0x4e, 0x61, 0x6d, 0x65, 0x0a, 0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72, 0x0a]); // "Name\nMüller\n" in Windows-1252
        const read = await readImportFile(new File([bytes], 'legacy.csv'));
        expect(read.sheets[0].rows[1]).toEqual(['Müller']);
    });

    test('refuses other file types', async () => {
        await expect(readImportFile(new File(['x'], 'report.xls'))).rejects.toMatchObject({ code: 'unsupported' });
    });
});

describe('mapping', () => {
    test('column names are unique and guesses use names and the catalogue', () => {
        const columns = columnNames(['Sample ID', 'HGB', '', 'mcv', 'HGB', 'Comment']);
        expect(columns).toEqual(['Sample ID', 'HGB', 'Column 3', 'mcv', 'HGB (2)', 'Comment']);
        expect(guessMapping(columns, 'results', 'wide', [cbc])).toEqual(['accession', 'result', 'ignore', 'result', 'ignore', 'ignore']);
        expect(guessMapping(['Barcode', 'Test', 'Parameter', 'Result', 'Units'], 'results', 'long')).toEqual(['accession', 'panel', 'code', 'value', 'unit']);
        expect(guessMapping(['Surname', 'First name', 'DOB', 'Tests', 'Order ID'], 'orders', 'wide')).toEqual(['familyName', 'givenName', 'dob', 'panels', 'externalId']);
        expect(applySaved(['Sample ID', 'New column'], { columns: [{ column: 'Sample ID', field: 'accession' }] })).toEqual(['accession', 'ignore']);
    });

    test('says what is missing', () => {
        expect(mappingProblems('results', 'wide', ['accession'])).toMatchObject({ ok: false, noResults: true });
        expect(mappingProblems('results', 'long', ['accession', 'code'])).toMatchObject({ ok: false, missing: ['value'] });
        expect(mappingProblems('orders', 'wide', ['familyName', 'panels']).ok).toBe(true);
    });

    test('wide rows become one item each; dates follow the chosen format', () => {
        const rows = dataRows([['Sample', 'DOB', 'HGB', 'MCV'], ['261208-0001', new Date(Date.UTC(1980, 3, 2)), '13.1', ''], ['', '', '', ''], ['261208-0002', '', '<5', '90']], 1);
        expect(rows.map((r) => r.n)).toEqual([2, 4]);
        const { items, refused } = buildItems({ kind: 'results', layout: 'wide', columns: ['Sample', 'DOB', 'HGB', 'MCV'], mapping: ['accession', 'dob', 'result', 'result'], rows, dateFormat: 'DD/MM/YYYY' });
        expect(refused).toEqual([]);
        expect(items[0]).toEqual({ rows: [2], accession: '261208-0001', panel: '', patient: { dob: '02/04/1980' }, results: [{ row: 2, code: 'HGB', value: '13.1', unit: '' }] });
        expect(items[1].results.map((r) => r.value)).toEqual(['<5', '90']);
    });

    test('long rows for one order and test make one item wherever they are', () => {
        const rows = dataRows([['Acc', 'Code', 'Value'], ['A1', 'HGB', '13'], ['A2', 'HGB', '12'], ['a1', 'MCV', '90'], ['A1', 'X', 'y'.repeat(5001)]], 1);
        const { items, refused } = buildItems({ kind: 'results', layout: 'long', columns: ['Acc', 'Code', 'Value'], mapping: ['accession', 'code', 'value'], rows, dateFormat: 'YYYY-MM-DD' });
        expect(items.map((i) => [i.rows, i.results.length])).toEqual([[[2, 4], 2], [[3], 1]]);
        expect(refused).toEqual([{ rows: [5], status: 'error', code: 'too_long', field: 'value' }]);
    });

    test('the CSV of rows not imported can’t run formulas', () => {
        const rows = [{ n: 2, cells: ['=HYPERLINK("x")', '-5', '-cmd', '@SUM(1)'] }];
        const csv = problemCsv(['A', 'B', 'C', 'D'], rows, [{ rows: [2], status: 'failed', message: 'No order' }], (o) => o.message);
        expect(csv.split('\r\n')[1]).toBe(`2,No order,"'=HYPERLINK(""x"")",-5,'-cmd,'@SUM(1)`);
    });
});

describe('wizard', () => {
    beforeEach(() => {
        for (const fn of Object.values(api)) fn.mockReset();
        auth.session = { user: { id: 'u-technician', name: 'Test technician', email: 'technician@lab.test', role: 'technician' } };
        api.fetchPanels.mockResolvedValue([cbc]);
        api.fetchImportMappings.mockResolvedValue([]);
        api.startImport.mockResolvedValue({ batch: { _id: 'b1' }, previous: null });
        api.previewImport.mockImplementation(async (_id, items) => ({
            items: items.map((i) => (i.accession === '261208-0009' ? { rows: i.rows, status: 'error', code: 'order_not_found', message: 'No order has this accession or barcode' } : { rows: i.rows, status: 'ready', accession: i.accession, panels: ['CBC'], revs: { CBC: 0 } })),
        }));
        api.commitImport.mockImplementation(async (_id, items) => ({
            items: items.map((i) => (i.accession === '261208-0009' ? { rows: i.rows, status: 'failed', code: 'order_not_found', message: 'No order has this accession or barcode' } : { rows: i.rows, status: 'imported', accession: i.accession, panels: ['CBC'] })),
        }));
        api.finishImport.mockResolvedValue({ _id: 'b1', status: 'done', counts: { imported: 1, skipped: 0, failed: 1 } });
    });

    test('maps, previews and imports a results file', async () => {
        window.history.pushState({}, '', '/imports');
        render(<App />);
        const input = await screen.findByLabelText('File');
        fireEvent.change(input, { target: { files: [csvFile('Sample ID,HGB,MCV\n261208-0001,13.1,90\n261208-0009,12,88\n')] } });

        const table = await screen.findByRole('table');
        await waitFor(() => expect(within(table).getByRole('combobox', { name: 'Import column Sample ID as' })).toHaveValue('accession'));
        expect(within(table).getByRole('combobox', { name: 'Import column HGB as' })).toHaveValue('result');
        expect(screen.getByText('2 rows')).toBeInTheDocument();
        expect(screen.queryByLabelText('Save these columns as')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
        expect(await screen.findByText('1 ready · 0 to check · 0 to skip · 1 with problems')).toBeInTheDocument();
        expect(api.startImport).toHaveBeenCalledWith(expect.objectContaining({ kind: 'results', fileName: 'results.csv', rowCount: 2, options: expect.objectContaining({ layout: 'wide', submit: false }) }));
        expect(api.previewImport.mock.calls[0][1][0]).toEqual({ rows: [2], accession: '261208-0001', panel: '', patient: {}, results: [{ row: 2, code: 'HGB', value: '13.1', unit: '' }, { row: 2, code: 'MCV', value: '90', unit: '' }] });
        expect(screen.getByText('No order has this accession or barcode')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Import 1 row' }));
        expect(await screen.findByText('1 imported · 0 skipped · 1 not imported')).toBeInTheDocument();
        // Every row is sent, with the revisions its preview saw.
        expect(api.commitImport.mock.calls[0][1].map((i) => [i.accession, i.revs])).toEqual([['261208-0001', { CBC: 0 }], ['261208-0009', undefined]]);
        expect(screen.getByRole('button', { name: 'Download rows not imported (CSV)' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: '261208-0001' })).toHaveAttribute('href', '/orders/261208-0001');
    });

    test('admins can save the columns for next time', async () => {
        auth.session = { user: { id: 'u-admin', name: 'Test admin', email: 'admin@lab.test', role: 'admin', twoFactorEnabled: true } };
        api.saveImportMapping.mockImplementation(async (m) => ({ _id: 'm1', ...m }));
        window.history.pushState({}, '', '/imports');
        render(<App />);
        fireEvent.change(await screen.findByLabelText('File'), { target: { files: [csvFile('Sample ID,HGB\n261208-0001,13.1\n')] } });
        fireEvent.change(await screen.findByLabelText('Save these columns as'), { target: { value: 'Analyzer A' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(api.saveImportMapping).toHaveBeenCalledWith({
                name: 'Analyzer A',
                kind: 'results',
                columns: [
                    { column: 'Sample ID', field: 'accession' },
                    { column: 'HGB', field: 'result' },
                ],
                options: { layout: 'wide', dateFormat: 'YYYY-MM-DD' },
            }),
        );
    });
});

describe('HL7 and historical kinds', () => {
    const admin = { user: { id: 'u-admin', name: 'Test admin', email: 'admin@lab.test', role: 'admin', twoFactorEnabled: true } };
    beforeEach(() => {
        for (const fn of Object.values(api)) fn.mockReset();
        api.fetchPanels.mockResolvedValue([cbc]);
        api.fetchImportMappings.mockResolvedValue([]);
    });

    test('historical records are offered to admins only', async () => {
        auth.session = { user: { id: 'u-technician', name: 'Test technician', email: 'technician@lab.test', role: 'technician' } };
        window.history.pushState({}, '', '/imports');
        const { unmount } = render(<App />);
        expect(await screen.findByRole('radio', { name: /HL7 result messages/ })).toBeInTheDocument();
        expect(screen.queryByRole('radio', { name: /Historical records/ })).not.toBeInTheDocument();
        unmount();
        auth.session = admin;
        render(<App />);
        expect(await screen.findByRole('radio', { name: /Historical records/ })).toBeInTheDocument();
    });

    test('an HL7 file is split into messages and each is sent as it is', async () => {
        auth.session = { user: { id: 'u-technician', name: 'Test technician', email: 'technician@lab.test', role: 'technician' } };
        api.startImport.mockResolvedValue({ batch: { _id: 'b2' }, previous: null });
        api.previewImport.mockImplementation(async (_id, items) => ({ items: items.map((i) => ({ rows: i.rows, status: 'ready', accession: '261208-0001' })) }));
        const msg = (id) => `MSH|^~\\&|LAB|A|SCOPEX|B|20261208101500||ORU^R01|${id}|P|2.5.1\rPID|1||000123||Testperson^Ada\rOBR|1|261208-0001||CBC\rOBX|1|NM|HGB||13.1|g/dL|||||F\r`;
        window.history.pushState({}, '', '/imports');
        render(<App />);
        fireEvent.click(await screen.findByRole('radio', { name: /HL7 result messages/ }));
        fireEvent.change(screen.getByLabelText('File'), { target: { files: [new File([msg('M1') + '\n' + msg('M2')], 'run.hl7')] } });
        expect(await screen.findByText('2 messages')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
        expect(await screen.findByText('2 ready · 0 to check · 0 to skip · 0 with problems')).toBeInTheDocument();
        expect(api.startImport).toHaveBeenCalledWith(expect.objectContaining({ kind: 'hl7', fileName: 'run.hl7', rowCount: 2 }));
        const sent = api.previewImport.mock.calls[0][1];
        expect(sent.map((i) => i.rows)).toEqual([[1], [2]]);
        expect(sent[1].message).toContain('|M2|');
        expect(screen.getByText(/M1 · Testperson, Ada/)).toBeInTheDocument();
    });

    test('historical files go to the server, which says how many records it found', async () => {
        auth.session = admin;
        api.uploadHistorical.mockResolvedValue({ batch: { _id: 'b3' }, previous: null, items: 2, refused: [] });
        api.previewImportRange.mockImplementation(async (_id, range) => ({ items: Array.from({ length: range.count }, (_, i) => ({ rows: [i + 2], status: 'ready' })) }));
        window.history.pushState({}, '', '/imports');
        render(<App />);
        fireEvent.click(await screen.findByRole('radio', { name: /Historical records/ }));
        const csv = 'Old order ID,MRN,Surname,Collected,Test,Code,Result\nOLD-1,000301,Formerly,2019-03-05,CBC,HGB,11.2\nOLD-2,000302,Formerly,2019-03-05,CBC,HGB,14\n';
        const file = csvFile(csv, 'old.csv');
        fireEvent.change(screen.getByLabelText('File'), { target: { files: [file] } });
        const table = await screen.findByRole('table');
        await waitFor(() => expect(within(table).getByRole('combobox', { name: 'Import column Old order ID as' })).toHaveValue('externalId'));
        expect(within(table).getByRole('combobox', { name: 'Import column Collected as' })).toHaveValue('collected');
        expect(screen.getByText(/released without review/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
        expect(await screen.findByText('2 ready · 0 to check · 0 to skip · 0 with problems')).toBeInTheDocument();
        expect(api.uploadHistorical).toHaveBeenCalledWith(file, expect.objectContaining({ columns: ['Old order ID', 'MRN', 'Surname', 'Collected', 'Test', 'Code', 'Result'], layout: 'long', sheet: 0, headerRow: 1 }));
        expect(api.previewImportRange).toHaveBeenCalledWith('b3', { start: 0, count: 2 });
        expect(api.startImport).not.toHaveBeenCalled();
    });
});

test('a file without a test column can be for one test', () => {
    const rows = dataRows([['Sample', 'HGB'], ['A1', '13']], 1);
    const { items } = buildItems({ kind: 'results', layout: 'wide', columns: ['Sample', 'HGB'], mapping: ['accession', 'result'], rows, dateFormat: 'YYYY-MM-DD', panel: 'CBC' });
    expect(items[0].panel).toBe('CBC');
});
