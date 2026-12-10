import { splitMessages } from '@scopex/shared/hl7/file';
import { Hl7Error, parseMessage, value } from '@scopex/shared/hl7/message';
import { ImportFileError, decode, sha256 } from './importFile';

// The largest message sent to the server, as the server allows.
export const MAX_MESSAGE = 100_000;
// Requests stay well under the API's 1 MB limit.
const CHUNK_BYTES = 600_000;
const CHUNK_ITEMS = 200;

// An HL7 file split into its messages, each with a short label to show in
// the preview (control ID and patient name). The server parses each one again.
export async function readHl7File(file) {
    const buffer = await file.arrayBuffer();
    let split;
    try {
        split = splitMessages(decode(buffer));
    } catch (err) {
        throw new ImportFileError(err instanceof Hl7Error ? 'not_hl7' : 'unreadable');
    }
    const messages = split.messages.map((text, i) => {
        let label = '';
        try {
            const m = parseMessage(text);
            const pid = m.segments.find((s) => s.name === 'PID');
            const name = [value(pid, 5, m.encoding), value(pid, 5, m.encoding, { component: 2 })].filter(Boolean).join(', ');
            label = [value(m.segments[0], 10, m.encoding), name].filter(Boolean).join(' · ');
        } catch {
            // The server says what is wrong with it.
        }
        return { n: i + 1, text, label };
    });
    return { name: file.name, size: file.size, sha256: await sha256(buffer), messages, declaredCount: split.declaredCount };
}

// Chunks of messages by count and by size.
export function messageChunks(items) {
    const out = [];
    let part = [];
    let bytes = 0;
    for (const item of items) {
        const size = item.message.length * 3;
        if (part.length && (part.length >= CHUNK_ITEMS || bytes + size > CHUNK_BYTES)) {
            out.push(part);
            part = [];
            bytes = 0;
        }
        part.push(item);
        bytes += size;
    }
    if (part.length) out.push(part);
    return out;
}
