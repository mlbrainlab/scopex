import net from 'node:net';
import { mkdir, rename, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { CONTROL_ID, EXPORT_FOLDER } from '@scopex/shared/bridge/contract';
import { frameMllp, MllpDecoder } from '@scopex/shared/hl7/mllp';
import { parseMessage, value } from '@scopex/shared/hl7/message';

// Results for an EMR: an ORU sent over MLLP, waiting for the EMR's ACK, or
// written as a file in a folder the EMR (or a file transfer) picks up.

export interface SendOutcome {
    outcome: 'accepted' | 'rejected' | 'failed';
    ackCode: string;
    // The EMR's reason when it refused (may name the patient: never logged),
    // else this bridge's own words.
    text: string;
    // Never reached the EMR (or the folder couldn't be written).
    unreachable?: boolean;
}

const CONNECT_MS = 10_000;

// Reads the EMR's answer. Only an ACK naming our control ID counts: an
// answer for another message is treated as no answer.
export function readAck(text: string, controlId: string): SendOutcome {
    let msa;
    let enc;
    try {
        const msg = parseMessage(text);
        enc = msg.encoding;
        msa = msg.segments.find((s) => s.name === 'MSA');
    } catch {
        return { outcome: 'failed', ackCode: '', text: 'The EMR answered with something that isn’t HL7' };
    }
    if (!msa || !enc) return { outcome: 'failed', ackCode: '', text: 'The EMR’s answer has no MSA segment' };
    const code = value(msa, 1, enc).toUpperCase().slice(0, 10);
    const about = value(msa, 2, enc);
    const reason = value(msa, 3, enc).slice(0, 200);
    if (about !== controlId) return { outcome: 'failed', ackCode: code.slice(0, 2), text: 'The EMR answered about another message' };
    if (code === 'AA' || code === 'CA') return { outcome: 'accepted', ackCode: code, text: '' };
    if (['AE', 'AR', 'CE', 'CR'].includes(code)) return { outcome: 'rejected', ackCode: code, text: reason || `The EMR answered ${code}` };
    return { outcome: 'failed', ackCode: code.slice(0, 2), text: `The EMR answered ${code || 'without a code'}` };
}

// One connection per message: connect, send, wait for the ACK, close.
export function sendMllp(
    host: string,
    port: number,
    hl7: string,
    controlId: string,
    { ackTimeoutMs = 30_000, signal }: { ackTimeoutMs?: number; signal?: AbortSignal } = {},
): Promise<SendOutcome> {
    return new Promise((resolve) => {
        if (signal?.aborted) return resolve({ outcome: 'failed', ackCode: '', text: 'stopped' });
        const socket = net.connect({ host, port });
        let settled = false;
        const decoder = new MllpDecoder();
        let connected = false;
        const fail = (text: string) => finish({ outcome: 'failed', ackCode: '', text, unreachable: !connected });
        const connectTimer = setTimeout(() => fail('connection timed out'), CONNECT_MS);
        let ackTimer: NodeJS.Timeout | undefined;
        const onAbort = () => fail('stopped');
        signal?.addEventListener('abort', onAbort, { once: true });

        function finish(result: SendOutcome) {
            if (settled) return;
            settled = true;
            clearTimeout(connectTimer);
            clearTimeout(ackTimer);
            signal?.removeEventListener('abort', onAbort);
            socket.destroy();
            resolve(result);
        }

        socket.on('connect', () => {
            connected = true;
            clearTimeout(connectTimer);
            socket.write(frameMllp(hl7));
            ackTimer = setTimeout(() => fail('no answer from the EMR in time'), ackTimeoutMs);
        });
        socket.on('data', (chunk: Buffer) => {
            const [first] = decoder.push(chunk);
            if (first !== undefined) finish(readAck(first, controlId));
        });
        socket.on('error', (err: NodeJS.ErrnoException) => fail((err.code ?? err.message).slice(0, 200)));
        socket.on('close', () => fail('the EMR closed the connection without answering'));
    });
}

// Writes <exportDir>/<folder>/<controlId>.hl7: first as a hidden temporary
// file, then renamed, so a program watching the folder never reads half a
// message. Readable by the bridge's user and group (0640 in 0750 folders),
// so a pickup program can run in the same group. The folder and name are checked again here: they come from
// Scopex, but a file path is this computer's business.
export async function writeExport(exportDir: string, folder: string, controlId: string, hl7: string): Promise<SendOutcome> {
    if (!EXPORT_FOLDER.test(folder) || folder.split('/').some((p) => p === '..' || p === '.')) return { outcome: 'rejected', ackCode: '', text: 'Not an allowed folder name' };
    if (!CONTROL_ID.test(controlId)) return { outcome: 'rejected', ackCode: '', text: 'Not an allowed file name' };
    const base = path.resolve(exportDir);
    const dir = path.resolve(base, folder);
    if (dir !== base && !dir.startsWith(base + path.sep)) return { outcome: 'rejected', ackCode: '', text: 'Not an allowed folder name' };
    const target = path.join(dir, `${controlId}.hl7`);
    const tmp = path.join(dir, `.${controlId}.hl7.tmp`);
    try {
        await mkdir(dir, { recursive: true, mode: 0o750 });
        // HL7 files end segments with CR; many readers expect a final one.
        await writeFile(tmp, hl7.endsWith('\r') ? hl7 : `${hl7}\r`, { encoding: 'utf8', mode: 0o640 });
        await rename(tmp, target);
        return { outcome: 'accepted', ackCode: '', text: '' };
    } catch (err) {
        await unlink(tmp).catch(() => {});
        const e = err as NodeJS.ErrnoException;
        return { outcome: 'failed', ackCode: '', text: (e.code ?? e.message).slice(0, 200), unreachable: true };
    }
}
