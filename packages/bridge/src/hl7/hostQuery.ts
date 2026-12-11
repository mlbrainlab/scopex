import { hl7Now } from '@scopex/shared/hl7/ack';
import { DEFAULT_ENCODING, escape, rawField, value, type Message } from '@scopex/shared/hl7/message';
import type { CodesFor, QueryAnswer } from '../astm/hostQuery.ts';

// Host query for HL7 analyzers, as IHE LAW describes it: the analyzer reads
// a tube's barcode and asks for its work with QBP^Q11 (query WOS, the
// specimen ID in QPD-3). The bridge answers RSP^K11 at once (QAK-2 OK, or NF
// when there is no open order), then, for an order, sends the work as an
// OML^O33: the patient, the specimen and one OBR per test in the analyzer's
// own codes. The analyzer answers that with ORL^O34, which is only logged.

// The specimen IDs a QBP^Q11 asks about, or null for any other message.
export function queriedIds(msg: Message): string[] | null {
    const msh = msg.segments[0];
    const enc = msg.encoding;
    if (value(msh, 9, enc) !== 'QBP' || value(msh, 9, enc, { component: 2 }) !== 'Q11') return null;
    const qpd = msg.segments.find((s) => s.name === 'QPD');
    const id = value(qpd, 3, enc).trim();
    return id ? [id] : [];
}

const e = (s: unknown) => escape(String(s ?? ''), DEFAULT_ENCODING);
const SEX: Record<string, string> = { F: 'F', M: 'M', O: 'O', U: 'U' };

// MSH for a message back to the analyzer: sender and receiver swapped.
function header(msg: Message, type: string, controlId: string, at: Date) {
    const msh = msg.segments[0];
    const raw = (n: number) => rawField(msh, n);
    return `MSH|^~\\&|${raw(5)}|${raw(6)}|${raw(3)}|${raw(4)}|${hl7Now(at)}||${type}|${e(controlId)}|P|${raw(12) || '2.5.1'}||||||UNICODE UTF-8`;
}

// The immediate answer: AA, with whether there is work (OK) or not (NF).
// The query itself (QPD) is sent back as it came, as the standard asks.
export function queryResponse(msg: Message, found: boolean, controlId: string, at = new Date()): string {
    const qpd = msg.segments.find((s) => s.name === 'QPD');
    const tag = rawField(qpd, 2);
    const original = rawField(msg.segments[0], 10);
    return [header(msg, 'RSP^K11^RSP_K11', controlId, at), `MSA|AA|${original}`, `QAK|${tag}|${found ? 'OK' : 'NF'}`, qpd ? qpd.fields.join('|') : 'QPD'].join('\r');
}

// The work for one specimen.
export function workOrder(msg: Message, { id, order }: QueryAnswer, codesFor: CodesFor, controlId: string, at = new Date()): string | null {
    if (!order) return null;
    const p = order.patient;
    const codes = [...new Set(order.panels.flatMap((panel) => codesFor(panel)))];
    const priority = order.priority === 'urgent' ? 'S' : 'R';
    const lines = [
        header(msg, 'OML^O33^OML_O33', controlId, at),
        `PID|1||${e(p.mrn)}^^^^MR||${e(p.familyName)}^${e(p.givenName)}||${p.dob.replace(/-/g, '').slice(0, 8)}|${SEX[p.sex] ?? 'U'}`,
        `SPM|1|${e(id)}`,
    ];
    codes.forEach((code, i) => {
        lines.push(`ORC|NW|${e(order.accession)}`);
        lines.push(`TQ1|1||||||||${priority}`);
        lines.push(`OBR|${i + 1}|${e(order.accession)}||${e(code)}^^99LAB`);
    });
    return lines.join('\r');
}
