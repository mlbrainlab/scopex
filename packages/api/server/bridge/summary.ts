import { components, parseMessage, text, value } from '@scopex/shared/hl7/message';
import { parseAstm } from '@scopex/shared/astm/records';
import { astmSummary } from './astm.ts';

// What a stored HL7 (or ASTM, see astm.ts) result message holds, for the message log: per order
// (OBR) the sample IDs and test, and each result's code, value, unit and
// status. Patient identity (PID) is left out; the raw text has it, for admins.
export interface MessageSummary {
    parts: { specimenIds: string[]; test: string; results: { code: string; name: string; value: string; unit: string; status: string }[] }[];
}

export function summarize(raw: string, protocol = 'hl7'): MessageSummary | null {
    try {
        if (protocol === 'astm') return astmSummary(parseAstm(raw));
        const msg = parseMessage(raw);
        const enc = msg.encoding;
        const parts: MessageSummary['parts'] = [];
        let current: MessageSummary['parts'][number] | undefined;
        for (const seg of msg.segments) {
            if (seg.name === 'OBR') {
                current = { specimenIds: [value(seg, 3, enc), value(seg, 2, enc)].map((s) => s.trim()).filter(Boolean), test: value(seg, 4, enc) || value(seg, 4, enc, { component: 4 }), results: [] };
                parts.push(current);
            } else if (seg.name === 'SPM' && current) {
                const id = value(seg, 2, enc).trim();
                if (id && !current.specimenIds.includes(id)) current.specimenIds.push(id);
            } else if (seg.name === 'OBX' && current) {
                const [code = '', name = '', , alt = '', altName = ''] = components(seg, 3, enc);
                current.results.push({
                    code: code || alt,
                    name: name || altName,
                    value: text(seg, 5, enc).slice(0, 500),
                    unit: value(seg, 6, enc) || value(seg, 6, enc, { component: 2 }),
                    status: value(seg, 11, enc),
                });
            }
        }
        return { parts };
    } catch {
        return null;
    }
}
