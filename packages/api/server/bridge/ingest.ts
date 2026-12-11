import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { Hl7Error, components, parseMessage } from '@scopex/shared/hl7/message';
import { AstmError, parseAstm } from '@scopex/shared/astm/records';
import { astmKey, astmParts, type AstmPart } from './astm.ts';
import type { MessageOutcome, PushedMessage, PushOutcome, PushStatus } from '@scopex/shared/bridge/contract';
import Message, { contentKey, MESSAGE_STATUSES } from '../models/Message.ts';
import Instrument from '../models/Instrument.ts';
import UnmatchedResult from '../models/UnmatchedResult.ts';
import Panel from '../models/Panel.js';
import { findPanel, norm } from '../catalogue/match.ts';
import { keyOf, partsOf, type Part } from '../imports/hl7.ts';
import { importResults, type ResultTarget } from '../imports/results.ts';
import { optionsSchema, type Context } from '../imports/common.ts';
import { Problem, type Actor } from '../problem.ts';

// Messages an analyzer sent through the lab bridge. The bridge answered the
// analyzer once the message was safe on its disk, so nothing here can ask
// the analyzer to send again: every message is recorded, and results that
// can't go to an order wait as unmatched results.

type InstrumentDoc = NonNullable<Awaited<ReturnType<typeof loadInstrument>>>;
const loadInstrument = (id: Types.ObjectId | string | null | undefined) => Instrument.findById(id).lean();
type CataloguePanels = Awaited<ReturnType<typeof loadPanels>>;
const loadPanels = () => Panel.find({}, { code: 1, codes: 1, analytes: 1 }).lean();

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

export const instrumentActor = (instrument: { _id: Types.ObjectId; name: string }): Actor => ({
    id: `instrument:${String(instrument._id)}`,
    name: `${instrument.name} (analyzer)`,
});

export interface IngestOutcome extends PushOutcome {
    counts?: { results: number; matched: number; unmatched: number; qc: number };
}

function outcomeOf(doc: { status?: string | null; code?: string | null; reason?: string | null }, queueId: string): IngestOutcome {
    const status = (doc.status === 'resolved' ? 'matched' : doc.status) as PushStatus;
    return { queueId, status, ...(doc.code ? { code: doc.code } : {}), ...(doc.reason ? { message: doc.reason } : {}) };
}

// The analyzer's own codes, mapped on the instrument, come before the
// catalogue's codes. A test code in OBR-4 that the catalogue doesn't know is
// dropped, so its results are matched among all the order's tests.
export function translate(results: ResultTarget['results'], instrument: Pick<InstrumentDoc, 'codeMap'>, panels: CataloguePanels): ResultTarget['results'] {
    const analytes = new Map<string, { panel: string; analyte: string }>();
    const tests = new Map<string, string>();
    for (const entry of instrument.codeMap ?? []) {
        if (!entry.code) continue;
        if (entry.analyte) analytes.set(norm(entry.code), { panel: String(entry.panel), analyte: entry.analyte });
        else if (entry.panel) tests.set(norm(entry.code), entry.panel);
    }
    return results.map((r) => {
        const mapped = analytes.get(norm(r.code));
        if (mapped) return { ...r, code: mapped.analyte, panel: mapped.panel, alt: [r.code, ...(r.alt ?? [])] };
        const panel = r.panel ?? '';
        const test = tests.get(norm(panel)) ?? (panel && findPanel(panels, panel) ? panel : '');
        return { ...r, panel: test };
    });
}

const isQc = (ids: string[], prefixes: string[]) =>
    ids.some((id) => {
        const text = id.trim().toLowerCase();
        return text && prefixes.some((p) => p.trim() && text.startsWith(p.trim().toLowerCase()));
    });

export const specimenIdOf = (target: Pick<ResultTarget, 'orderIds'>) => target.orderIds.map((id) => id.trim()).find(Boolean) ?? '';

// One part (one OBR) to its order. A concurrent edit to the same draft is
// tried again once.
export async function matchPart(
    target: ResultTarget,
    instrument: InstrumentDoc,
    panels: CataloguePanels,
    { messageId, actor = instrumentActor(instrument) }: { messageId: string; actor?: Actor },
) {
    const ctx: Context = {
        batch: messageId,
        actor,
        options: { ...optionsSchema.parse({}), submit: instrument.resultMode === 'review' },
        dryRun: false,
    };
    const translated = { ...target, results: translate(target.results, instrument, panels) };
    let outcome = await importResults(translated, ctx, 'instrument', { live: true, instrument: instrument.name });
    if (outcome.code === 'changed') outcome = await importResults(translated, ctx, 'instrument', { live: true, instrument: instrument.name });
    const matched = outcome.status === 'imported' || outcome.code === 'unchanged';
    return { matched, outcome };
}

interface Stored {
    instrument?: InstrumentDoc | null;
    status: (typeof MESSAGE_STATUSES)[number];
    code?: string;
    reason?: string;
    extra?: Record<string, unknown>;
}

async function store(bridgeId: Types.ObjectId, pushed: PushedMessage, raw: string, { instrument, status, code, reason, extra = {} }: Stored) {
    return Message.create({
        direction: 'in',
        channel: 'instrument',
        protocol: pushed.protocol,
        bridge: bridgeId,
        queueId: pushed.queueId,
        instrument: instrument?._id,
        receivedAt: new Date(pushed.receivedAt),
        sha256: sha256(raw),
        raw,
        status,
        ...(code ? { code, reason } : {}),
        ...extra,
    });
}

// Records one delivered message and sends its results to their orders.
// Delivering the same message again (same bridge, same queue id) changes
// nothing and returns the outcome it had. A message whose processing was
// cut off (the server stopped half way) is processed again when the bridge
// sends it again; until then the bridge keeps it as not yet delivered.
const STALE_MS = 60_000;

export async function ingest(bridge: { _id: Types.ObjectId }, pushed: PushedMessage, retried = false): Promise<IngestOutcome> {
    const { queueId } = pushed;
    try {
        const earlier = await Message.findOne({ bridge: bridge._id, queueId }, { status: 1, code: 1, reason: 1, createdAt: 1, instrument: 1, raw: 1, protocol: 1 }).lean();
        if (earlier && earlier.status !== 'received') return outcomeOf(earlier, queueId);
        if (earlier) {
            const instrument = await loadInstrument(earlier.instrument);
            if (!instrument || Date.now() - new Date(earlier.createdAt as Date).getTime() < STALE_MS) return { queueId, status: 'received' };
            return await processStored(earlier, instrument, queueId);
        }

        const instrument = await Instrument.findOne({ _id: pushed.instrument, bridge: bridge._id }).lean();
        const error = async (code: string, reason: string, raw = pushed.raw) => outcomeOf(await store(bridge._id, pushed, raw, { instrument, status: 'error', code, reason }), queueId);
        if (!instrument) return await error('unknown_instrument', 'This instrument isn’t set up for this bridge');

        let ck: string;
        let text: string;
        let parts: (Part | AstmPart)[];
        let base: Record<string, unknown>;
        let recordsHash = '';
        try {
            if (pushed.protocol === 'astm') {
                const message = parseAstm(pushed.raw);
                text = pushed.raw;
                parts = astmParts(message);
                const k = astmKey(message, String(instrument._id));
                recordsHash = k.key.controlId;
                // ASTM has no control ID. Each arrival gets its own key; a
                // repeat is found by the records' hash (below).
                ck = contentKey('in', { ...k.key, sentAt: new Date(pushed.receivedAt).toISOString() });
                base = { sender: k.sender, sentAt: k.sentAt, type: 'ASTM', recordsHash };
            } else {
                const msg = parseMessage(pushed.raw);
                text = msg.text;
                const [kind = '', event = ''] = components(msg.segments[0], 9, msg.encoding);
                const type = [kind, event].filter(Boolean).join('^');
                if (kind !== 'ORU' || event !== 'R01') return await error('not_oru', `Only result messages (ORU^R01) are read; this is ${type || 'not marked'}`, msg.text);
                const key = keyOf(msg, msg.encoding);
                parts = partsOf(msg, msg.encoding);
                ck = contentKey('in', key);
                base = { ...key, type };
            }
        } catch (err) {
            if (err instanceof Hl7Error || err instanceof AstmError || err instanceof Problem) return await error(err.code, err.message);
            throw err;
        }
        base.specimenIds = [...new Set(parts.map((p) => specimenIdOf(p.target)).filter(Boolean))];
        const seen = recordsHash ? await astmRepeatOf(instrument._id, recordsHash, new Date(pushed.receivedAt)) : await Message.findOne({ contentKey: ck }, { sha256: 1 }).lean();
        if (seen) {
            const same = pushed.protocol === 'astm' || seen.sha256 === sha256(text);
            const doc = await store(bridge._id, pushed, text, {
                instrument,
                status: same ? 'duplicate' : 'error',
                ...(same ? {} : { code: 'message_differs', reason: 'A different message with the same sender, control ID and time was already received. Ask the analyzer’s supplier which one is right.' }),
                extra: { ...base, duplicateOf: seen._id },
            });
            return outcomeOf(doc, queueId);
        }
        const doc = await store(bridge._id, pushed, text, { instrument, status: 'received', extra: { ...base, contentKey: ck } });
        return await processStored(doc, instrument, queueId, parts);
    } catch (err) {
        // The same delivery, or the same message from another delivery,
        // stored at the same moment: answer as the stored one does.
        if ((err as { code?: number }).code === 11000 && !retried) return ingest(bridge, pushed, true);
        throw err;
    }
}

// The results of a stored message, each part (OBR) to its order.
// An ASTM analyzer that missed the bridge's acknowledgement sends the same
// records again, often with a new header time, within seconds or minutes.
// The same records much later are sent on purpose (an operator resending
// after the specimen was received, or a QC sample with the same values on
// another day), so they are processed.
export const ASTM_REPEAT_MS = 10 * 60_000;
function astmRepeatOf(instrument: Types.ObjectId, recordsHash: string, at: Date) {
    return Message.findOne(
        { instrument, recordsHash, duplicateOf: { $exists: false }, receivedAt: { $gte: new Date(at.getTime() - ASTM_REPEAT_MS), $lte: new Date(at.getTime() + ASTM_REPEAT_MS) } },
        { sha256: 1 },
    )
        .sort({ receivedAt: -1 })
        .lean();
}

// Parts of a stored message, read again.
export function partsOfStored(doc: { raw?: string | null; protocol?: string | null }): (Part | AstmPart)[] {
    if (doc.protocol === 'astm') return astmParts(parseAstm(String(doc.raw)));
    const msg = parseMessage(String(doc.raw));
    return partsOf(msg, msg.encoding);
}

async function processStored(doc: { _id: Types.ObjectId; raw?: string | null; protocol?: string | null }, instrument: InstrumentDoc, queueId: string, given?: (Part | AstmPart)[]): Promise<IngestOutcome> {
    let parts = given;
    if (!parts) {
        parts = partsOfStored(doc);
        // Processed before it stopped: start the unmatched list again.
        await UnmatchedResult.deleteMany({ message: doc._id, status: 'open' });
    }
    const prefixes = instrument.qcPrefixes ?? [];
    const panels = await loadPanels();
    const counts = { results: 0, matched: 0, unmatched: 0, qc: 0 };
    const accessions = new Set<string>();
    let firstProblem: { code: string; reason: string } | undefined;
    for (const part of parts) {
        const n = part.target.results.length;
        counts.results += n;
        if (!n) continue;
        if (('qc' in part && part.qc) || isQc(part.target.orderIds, prefixes)) {
            counts.qc += n;
            continue;
        }
        const { matched, outcome } = await matchPart(part.target, instrument, panels, { messageId: String(doc._id) });
        if (matched) {
            counts.matched += n;
            if (outcome.accession) accessions.add(outcome.accession);
            continue;
        }
        counts.unmatched += n;
        const code = outcome.code ?? 'not_matched';
        const reason = outcome.message ?? 'The results couldn’t be matched';
        firstProblem ??= { code, reason };
        await UnmatchedResult.create({
            message: doc._id,
            instrument: instrument._id,
            specimenId: specimenIdOf(part.target),
            orderIds: part.target.orderIds,
            panel: part.target.panel,
            results: part.target.results,
            ...(part.target.patient ? { patient: part.target.patient } : {}),
            ...(outcome.accession ? { accession: outcome.accession } : {}),
            code,
            reason,
        });
    }
    const status: MessageOutcome = counts.unmatched ? (counts.matched ? 'partial' : 'unmatched') : counts.qc && !counts.matched ? 'qc' : 'matched';
    await Message.updateOne(
        { _id: doc._id },
        { $set: { status, counts, accessions: [...accessions], ...(firstProblem ? { code: firstProblem.code, reason: firstProblem.reason } : {}) } },
    );
    return { ...outcomeOf({ status, ...firstProblem }, queueId), counts };
}

// After an unmatched result is resolved: when none of the message's results
// still wait, the message is marked resolved.
export async function settleMessage(messageId: Types.ObjectId) {
    const open = await UnmatchedResult.exists({ message: messageId, status: 'open' });
    if (!open) await Message.updateOne({ _id: messageId, status: { $in: ['unmatched', 'partial'] } }, { $set: { status: 'resolved' } });
}

export { loadInstrument, loadPanels };
