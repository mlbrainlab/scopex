import { Hl7Error, segmentLines } from './message.ts';

// An HL7 file: one message, several one after another, or a batch file
// wrapped in FHS/BHS ... BTS/FTS segments. MLLP framing bytes, if the file
// was captured from a network link, are ignored, as are blank lines.

export interface Hl7File {
    // Each message, segments ending in \r.
    messages: string[];
    // The message count BTS-1 gave, when the file had one.
    declaredCount?: number;
}

const BATCH = new Set(['FHS', 'BHS', 'BTS', 'FTS']);

export function splitMessages(text: string): Hl7File {
    const messages: string[][] = [];
    let declaredCount: number | undefined;
    let line = 0;
    for (const segment of segmentLines(text)) {
        line += 1;
        const name = segment.slice(0, 3);
        if (BATCH.has(name)) {
            if (name === 'BTS') {
                const n = Number(segment.split(segment[3] ?? '|')[1]);
                if (Number.isInteger(n) && n >= 0) declaredCount = (declaredCount ?? 0) + n;
            }
            continue;
        }
        if (name === 'MSH') messages.push([segment]);
        else if (!messages.length) throw new Hl7Error('not_hl7', `Segment ${line} comes before the first MSH segment`);
        else messages.at(-1)!.push(segment);
    }
    if (!messages.length) throw new Hl7Error('not_hl7', 'The file holds no HL7 message (no MSH segment)');
    return { messages: messages.map((m) => m.join('\r') + '\r'), ...(declaredCount != null ? { declaredCount } : {}) };
}
