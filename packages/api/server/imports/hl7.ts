import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Hl7Error, components, hl7Date, parseMessage, repetitions, text, value, type Encoding, type Message as Hl7Message, type Segment } from '@scopex/shared/hl7/message';
import Message, { contentKey } from '../models/Message.ts';
import { fail, refused, rowNumbers, skip, type Context, type ItemOutcome, type Note } from './common.ts';
import { importResults, type ResultTarget } from './results.ts';

// HL7 v2 result files (ORU^R01). The browser splits the file into messages
// and sends each one as it is; the server parses it, so what is checked is
// what is kept.

export const MAX_MESSAGE = 100_000;

export const hl7Item = z.object({
    rows: rowNumbers.max(1),
    message: z.string().min(1).max(MAX_MESSAGE),
    // Revisions seen in the preview, by "<part>:<test code>".
    revs: z.record(z.string(), z.number().int().nonnegative()).optional(),
});
export type Hl7Item = z.infer<typeof hl7Item>;

// OBX-11. Final and corrected results are imported; preliminary ones as a
// draft that isn't submitted; the rest say there is no result to import.
const FINAL = new Set(['F', 'C', '']);
const PRELIMINARY = new Set(['P', 'R', 'S']);
const NO_RESULT: Record<string, string> = { X: 'can’t be obtained', D: 'deleted', W: 'wrong patient or posted in error', I: 'pending', N: 'not asked for', U: 'unknown status' };

export interface Part {
    target: ResultTarget;
    notes: Note[];
}

// The message's identity for spotting a repeat.
export function keyOf(msg: Hl7Message, enc: Encoding) {
    const msh = msg.segments[0];
    const controlId = value(msh, 10, enc).trim();
    if (!controlId) throw fail('no_control_id', 'The message has no control ID (MSH-10), so a repeat couldn’t be recognised');
    return { sender: `${text(msh, 3, enc)}|${text(msh, 4, enc)}`, controlId, sentAt: value(msh, 7, enc).trim() };
}

function patientOf(pid: Segment | undefined, enc: Encoding): ResultTarget['patient'] {
    if (!pid) return undefined;
    // PID-3 may list several identifiers; the medical record number is the
    // one typed MR, else the first.
    const ids = repetitions(pid, 3, enc).map((_, rep) => components(pid, 3, enc, rep));
    const mrn = (ids.find((c) => c[4] === 'MR') ?? ids[0])?.[0] ?? '';
    const dobText = value(pid, 7, enc);
    const dob = dobText ? hl7Date(dobText) : '';
    if (dob === null) throw fail('bad_date', 'The date of birth (PID-7) isn’t a real date');
    return { mrn, familyName: value(pid, 5, enc), givenName: value(pid, 5, enc, { component: 2 }), dob };
}

// OBX-5 as the text Scopex stores, by value type (OBX-2).
function resultText(obx: Segment, enc: Encoding, code: string): string {
    const type = value(obx, 2, enc).toUpperCase();
    const reps = repetitions(obx, 5, enc).map((_, rep) => rep);
    switch (type) {
        case 'NM':
            return value(obx, 5, enc).trim();
        case 'ST':
        case 'TX':
        case 'FT':
            return reps.map((rep) => text(obx, 5, enc, rep)).join('\n').trim();
        case 'CWE':
        case 'CE':
        case 'CNE':
        case 'CF': {
            const [id = '', label = ''] = components(obx, 5, enc);
            return (label || id).trim();
        }
        case 'SN': {
            // Comparator and number ("<^20"); ranges and ratios aren't results Scopex stores.
            const [comparator = '', num = '', sep = '', num2 = ''] = components(obx, 5, enc);
            if (sep || num2) throw fail('unsupported_value', `${code}: ranges and ratios (SN) can’t be imported`);
            if (comparator && !['<', '>', '<=', '>=', '='].includes(comparator)) throw fail('unsupported_value', `${code}: the comparator ${comparator} isn’t supported`);
            return `${comparator === '=' ? '' : comparator}${num}`.trim();
        }
        case '':
            return value(obx, 5, enc).trim();
        default:
            throw fail('unsupported_type', `${code}: results of type ${type} can’t be imported`);
    }
}

// One part per order: the OBR groups that name the same order.
export function partsOf(msg: Hl7Message, enc: Encoding): Part[] {
    const pid = msg.segments.find((s) => s.name === 'PID');
    const patient = patientOf(pid, enc);
    const parts = new Map<string, Part>();
    let current: { ids: string[]; panel: string; part: Part } | null = null;
    let obxNumber = 0;
    for (const seg of msg.segments) {
        if (seg.name === 'OBR') {
            const ids = [value(seg, 3, enc), value(seg, 2, enc)];
            const panel = value(seg, 4, enc) || value(seg, 4, enc, { component: 4 });
            const key = ids.map((id) => id.trim()).join('|');
            const part = parts.get(key) ?? { target: { rows: [], orderIds: ids, panel: '', results: [], ...(patient ? { patient } : {}) }, notes: [] };
            parts.set(key, part);
            current = { ids, panel, part };
        } else if (seg.name === 'SPM' && current) {
            // The specimen's barcode, tried after the OBR's numbers.
            current.part.target.orderIds.push(value(seg, 2, enc), value(seg, 2, enc, { component: 2 }));
        } else if (seg.name === 'OBX') {
            obxNumber += 1;
            if (!current) throw fail('bad_message', `OBX ${obxNumber} comes before any OBR segment`);
            const [code = '', , , altCode = ''] = components(seg, 3, enc);
            const label = code || altCode || `OBX ${obxNumber}`;
            if (!code && !altCode) throw fail('no_code', `${label} has no observation code (OBX-3)`);
            const status = value(seg, 11, enc).toUpperCase();
            if (status in NO_RESULT) {
                current.part.notes.push({ code: 'no_result', message: `${label}: no result (${NO_RESULT[status]})` });
                continue;
            }
            if (!FINAL.has(status) && !PRELIMINARY.has(status)) throw fail('bad_status', `${label}: the result status ${status} isn’t known`);
            current.part.target.results.push({
                row: obxNumber,
                code: code || altCode,
                alt: code && altCode ? [altCode] : [],
                panel: current.panel,
                value: resultText(seg, enc, label),
                unit: value(seg, 6, enc) || value(seg, 6, enc, { component: 2 }),
                preliminary: PRELIMINARY.has(status),
            });
        }
    }
    if (!parts.size) throw fail('no_results', 'The message has no OBR segment');
    return [...parts.values()];
}

const hashOf = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

// One message: checked as a whole, then each order's results saved.
export async function importHl7Item(item: Hl7Item, ctx: Context): Promise<ItemOutcome> {
    const { rows } = item;
    try {
        let msg: Hl7Message;
        try {
            msg = parseMessage(item.message);
        } catch (err) {
            if (err instanceof Hl7Error) throw fail(err.code === 'empty' ? 'not_hl7' : err.code, err.message);
            throw err;
        }
        const enc = msg.encoding;
        const msh = msg.segments[0];
        const [kind = '', event = ''] = components(msh, 9, enc);
        if (kind !== 'ORU' || event !== 'R01') throw fail('not_oru', `Only result messages (ORU^R01) can be imported; this is ${[kind, event].filter(Boolean).join('^') || 'not marked'}`);
        const key = keyOf(msg, enc);
        const sha256 = hashOf(msg.text);
        const seen = await Message.findOne({ contentKey: contentKey('in', key) }, { sha256: 1 }).lean();
        if (seen?.sha256 === sha256) throw skip('duplicate_message', 'This message was already imported');
        if (seen) throw fail('message_differs', 'A different message with the same sender, control ID and time was already imported. Ask the sender which one is right.');

        const parts = partsOf(msg, enc);
        const outcomes: ItemOutcome[] = [];
        for (const [i, part] of parts.entries()) {
            const revs = Object.fromEntries(
                Object.entries(item.revs ?? {})
                    .filter(([k]) => k.startsWith(`${i}:`))
                    .map(([k, v]) => [k.slice(String(i).length + 1), v]),
            );
            const target = { ...part.target, rows, revs };
            if (!target.results.length) {
                outcomes.push({ rows, status: ctx.dryRun ? 'skip' : 'skipped', code: 'no_values', message: 'No results to import', warnings: part.notes });
                continue;
            }
            const outcome = await importResults(target, ctx, 'hl7');
            outcomes.push({ ...outcome, warnings: [...part.notes, ...(outcome.warnings ?? [])] });
            // A refusal in a preview, or a failure, stops the message.
            if (outcome.status === 'error' || outcome.status === 'failed') break;
        }
        const combined = combine(rows, outcomes, ctx.dryRun);
        if (!ctx.dryRun && combined.status === 'imported') {
            try {
                await Message.create({ direction: 'in', channel: 'file', ...key, contentKey: contentKey('in', key), type: 'ORU^R01', sha256, raw: msg.text, batch: ctx.batch, accessions: combined.accession ? [combined.accession] : [] });
            } catch (err) {
                // The same message twice in one file: the first is kept.
                if ((err as { code?: number }).code !== 11000) throw err;
            }
        }
        return combined;
    } catch (err) {
        return refused(rows, err, ctx.dryRun);
    }
}

// The parts' outcomes as the message's own.
function combine(rows: number[], outcomes: ItemOutcome[], dryRun: boolean): ItemOutcome {
    const accessions = [...new Set(outcomes.map((o) => o.accession).filter(Boolean))] as string[];
    const base = {
        rows,
        ...(accessions.length ? { accession: accessions.join(', ') } : {}),
        panels: [...new Set(outcomes.flatMap((o) => o.panels ?? []))],
        warnings: outcomes.flatMap((o) => o.warnings ?? []),
        changes: outcomes.flatMap((o) => o.changes ?? []),
        revs: Object.fromEntries(outcomes.flatMap((o, i) => Object.entries(o.revs ?? {}).map(([code, rev]) => [`${i}:${code}`, rev]))),
    };
    const bad = outcomes.find((o) => o.status === 'error' || o.status === 'failed');
    const done = outcomes.filter((o) => o.status === 'imported');
    if (bad) {
        const message = done.length ? `${bad.message} (${done.map((o) => o.accession).join(', ')} imported)` : bad.message;
        return { ...base, status: bad.status, code: bad.code!, message: message! };
    }
    const live = outcomes.filter((o) => o.status !== 'skip' && o.status !== 'skipped');
    if (!live.length) {
        const first = outcomes[0]!;
        return { ...base, status: dryRun ? 'skip' : 'skipped', code: first.code!, message: first.message! };
    }
    if (dryRun) return { ...base, status: base.warnings.length ? 'warning' : 'ready' };
    return { ...base, status: 'imported' };
}
