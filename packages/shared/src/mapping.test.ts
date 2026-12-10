import { describe, expect, test } from 'vitest';
import { buildItems, columnNames, dataRows, guessMapping, mappingProblems } from './mapping.ts';

// Historical records: synthetic rows only.
describe('historical records', () => {
    const header = ['Old order ID', 'MRN', 'Surname', 'First name', 'Date of birth', 'Collected', 'Released', 'Verified by', 'Test', 'Code', 'Result', 'Units', 'Reference range', 'Flag'];
    const sheet = [
        header,
        ['OLD-1', '000101', 'Sampleton', 'Ada', '1984-02-29', '2019-03-05', '2019-03-06', 'Dr Former', 'CBC', 'Hemoglobin', '11.2', 'g/dL', '12-15.5', 'L'],
        ['OLD-2', '000102', 'Testwell', 'Ben', '1990-11-05', '2019-03-05', '', '', 'CBC', 'Hemoglobin', '14.0', 'g/dL', '', ''],
        ['OLD-1', '000101', '', '', '', '', '', '', 'CBC', 'Platelets', '250', '×10⁹/L', '150-400', ''],
        ['OLD-3', '000103', 'Demoson', 'Cara', '2001-07-14', '2019-03-07', '', '', 'CBC', 'Hemoglobin', '13', 'g/dL', '', ''],
        ['OLD-3', '000999', 'Demoson', 'Cara', '2001-07-14', '2019-03-07', '', '', 'CBC', 'MCV', '88', 'fL', '', ''],
    ];

    test('columns are guessed by name', () => {
        expect(guessMapping(columnNames(header), 'historical', 'long')).toEqual(['externalId', 'mrn', 'familyName', 'givenName', 'dob', 'collected', 'released', 'verifier', 'panel', 'code', 'value', 'unit', 'range', 'flag']);
        expect(mappingProblems('historical', 'long', ['externalId', 'mrn', 'code', 'value']).missing).toEqual(['collected']);
    });

    test('rows of one old order make one item, wherever they are; rows that disagree are refused', () => {
        const columns = columnNames(header);
        const mapping = guessMapping(columns, 'historical', 'long');
        const { items, refused } = buildItems({ kind: 'historical', layout: 'long', columns, mapping, rows: dataRows(sheet, 1), dateFormat: 'YYYY-MM-DD' });
        expect(items.map((i) => [i.externalId, i.rows])).toEqual([
            ['OLD-1', [2, 4]],
            ['OLD-2', [3]],
        ]);
        expect(items[0]).toMatchObject({ mrn: '000101', collected: '2019-03-05', released: '2019-03-06', verifier: 'Dr Former' });
        expect(items[0]!.results).toEqual([
            { row: 2, panel: 'CBC', code: 'Hemoglobin', value: '11.2', unit: 'g/dL', range: '12-15.5', flag: 'L' },
            { row: 4, panel: 'CBC', code: 'Platelets', value: '250', unit: '×10⁹/L', range: '150-400', flag: '' },
        ]);
        expect(refused).toEqual([{ rows: [5, 6], status: 'error', code: 'group_differs' }]);
    });

    test('wide layout: a column per result; date cells in the chosen format', () => {
        const rows = [
            ['Order', 'MRN', 'Collected', 'Hemoglobin', 'MCV'],
            ['OLD-9', '000109', new Date(Date.UTC(2019, 2, 5)), '12.1', ''],
        ];
        const columns = columnNames(rows[0]!);
        const mapping = ['externalId', 'mrn', 'collected', 'result', 'result'];
        const { items } = buildItems({ kind: 'historical', layout: 'wide', columns, mapping, rows: dataRows(rows, 1), dateFormat: 'DD/MM/YYYY', panel: 'CBC' });
        expect(items[0]).toMatchObject({ externalId: 'OLD-9', collected: '05/03/2019', results: [{ row: 2, code: 'Hemoglobin', value: '12.1', panel: 'CBC' }] });
    });
});
