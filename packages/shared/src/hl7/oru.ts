import { hl7Now } from './ack.ts';
import { DEFAULT_ENCODING, escape } from './message.ts';

// An ORU^R01 with one test's released results, as Scopex sends it to an EMR
// (HL7 v2.5.1, UTF-8), in original acknowledgment mode: MSH-15 and MSH-16
// are left empty, so the EMR answers each message with AA, AE or AR. One message per test (per report version): ORC and
// OBR name the EMR's placer number and Scopex's accession; one OBX per
// result, with its unit, range and flag; the report comment as NTE.
// A correction is marked C (OBR-25, OBX-11), otherwise F.

export interface OruValue {
    key: string;
    label?: string | null;
    type?: string | null;
    value?: string | null;
    comparator?: string | null;
    num?: number | null;
    unit?: string | null;
    refRange?: { low?: number | null; high?: number | null; text?: string | null } | null;
    flag?: string | null;
    loinc?: string | null;
}

export interface OruInput {
    controlId: string;
    at?: Date;
    sender: { app: string; facility: string };
    receiver: { app: string; facility: string };
    patient: { mrn: string; familyName: string; givenName?: string | null; dob?: string | null; sex?: string | null };
    // The EMR's placer number (empty for an order made in Scopex) and Scopex's accession.
    placer: string;
    accession: string;
    clinician?: string | null;
    // The test as the EMR knows it, else Scopex's code.
    test: { code: string; name: string; system: string };
    collectedAt?: Date | null;
    verifiedAt: Date;
    correction: boolean;
    comment?: string | null;
    values: OruValue[];
}

const e = (s: unknown) => escape(String(s ?? ''), DEFAULT_ENCODING);
const ts = (d: Date | null | undefined) => (d ? hl7Now(d) : '');
// A clinician Scopex knows only by name: the name goes in XCN.2, not the ID.
const xcn = (name: string | null | undefined) => (name?.trim() ? `^${e(name.trim())}` : '');
const ymd = (d: string | null | undefined) => (/^\d{4}-\d{2}-\d{2}$/.test(d ?? '') ? d!.replaceAll('-', '') : '');

function range(r: OruValue['refRange']): string {
    if (!r) return '';
    const low = r.low ?? null;
    const high = r.high ?? null;
    if (low != null && high != null) return `${low}-${high}`;
    if (low != null) return `>${low}`;
    if (high != null) return `<${high}`;
    return r.text ?? '';
}

// The value and its HL7 type: SN for a bound such as <5, NM for a number,
// TX for long text, ST otherwise.
function typed(v: OruValue): [string, string] {
    if (v.type === 'numeric' && v.comparator && v.num != null) return ['SN', `${e(v.comparator)}^${v.num}`];
    // As entered when it's plain; otherwise (a decimal comma) the number read from it.
    if (v.type === 'numeric' && v.num != null) return ['NM', /^-?\d+(\.\d+)?$/.test(String(v.value ?? '').trim()) ? String(v.value).trim() : String(v.num)];
    return [v.type === 'longtext' ? 'TX' : 'ST', e(v.value)];
}

function identifier(v: OruValue): string {
    const local = `${e(v.key)}^${e(v.label ?? v.key)}^L`;
    return v.loinc ? `${e(v.loinc)}^${e(v.label ?? v.key)}^LN^${e(v.key)}^${e(v.label ?? v.key)}^L` : local;
}

export function buildOru(input: OruInput): string {
    const status = input.correction ? 'C' : 'F';
    const p = input.patient;
    const segments = [
        `MSH|^~\\&|${e(input.sender.app)}|${e(input.sender.facility)}|${e(input.receiver.app)}|${e(input.receiver.facility)}|${ts(input.at ?? new Date())}||ORU^R01^ORU_R01|${e(input.controlId)}|P|2.5.1||||||UNICODE UTF-8`,
        `PID|1||${e(p.mrn)}^^^^MR||${e(p.familyName)}^${e(p.givenName)}||${ymd(p.dob)}|${e(p.sex ?? 'U')}`,
        `ORC|RE|${e(input.placer)}|${e(input.accession)}||CM||||${ts(input.verifiedAt)}|||${xcn(input.clinician)}`,
        `OBR|1|${e(input.placer)}|${e(input.accession)}|${e(input.test.code)}^${e(input.test.name)}^${e(input.test.system)}|||${ts(input.collectedAt)}|||||||||${xcn(input.clinician)}||||||${ts(input.verifiedAt)}|||${status}`,
    ];
    if (input.comment?.trim()) segments.push(`NTE|1|L|${e(input.comment.trim())}`);
    let n = 0;
    for (const v of input.values) {
        if (v.value == null || String(v.value).trim() === '') continue;
        const [type, value] = typed(v);
        n += 1;
        segments.push(`OBX|${n}|${type}|${identifier(v)}||${value}|${e(v.unit)}|${e(range(v.refRange))}|${e(v.flag)}|||${status}|||${ts(input.collectedAt)}`);
    }
    return segments.join('\r');
}
