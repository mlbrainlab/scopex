import { escape, rawField, type Message } from './message.ts';

// HL7 v2 acknowledgements (original mode). AA: accepted. AE: error, AR:
// rejected; a sender normally sends again after either.
export type AckCode = 'AA' | 'AE' | 'AR';

// The time as HL7 writes it: YYYYMMDDHHMMSS in UTC, with the offset.
export function hl7Now(at = new Date()): string {
    const iso = at.toISOString();
    return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}+0000`;
}

export interface AckOptions {
    code: AckCode;
    // Shown to the sender with AE or AR, in MSA-3.
    text?: string;
    // MSH-10 of the acknowledgement itself.
    controlId: string;
    at?: Date;
}

// The acknowledgement for a message: sender and receiver swapped, MSA-2
// naming the message's control ID, the same version and encoding.
export function buildAck(msg: Message, { code, text = '', controlId, at = new Date() }: AckOptions): string {
    const enc = msg.encoding;
    const msh = msg.segments[0];
    const field = (n: number) => rawField(msh, n);
    const separators = `${enc.component}${enc.repetition}${enc.escape}${enc.subcomponent}`;
    const trigger = field(9).split(enc.component)[1] ?? '';
    const header = [
        'MSH',
        separators,
        field(5),
        field(6),
        field(3),
        field(4),
        hl7Now(at),
        '',
        ['ACK', trigger].filter(Boolean).join(enc.component),
        escape(controlId, enc),
        field(11) || 'P',
        field(12) || '2.5.1',
    ].join(enc.field);
    const msa = ['MSA', code, field(10), text ? escape(text, enc) : ''].join(enc.field).replace(new RegExp(`\\${enc.field}+$`), '');
    return `${header}\r${msa}\r`;
}
