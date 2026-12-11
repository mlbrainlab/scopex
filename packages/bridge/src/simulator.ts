import net from 'node:net';
import { MllpDecoder, frameMllp } from '@scopex/shared/hl7/mllp';
import { hl7Now } from '@scopex/shared/hl7/ack';

// An analyzer for development and tests: it sends HL7 result messages
// (ORU^R01) over MLLP, with synthetic values, and reads the acknowledgements.
// Real analyzers differ in their codes and habits; profiles for them go in
// docs/instruments/.

export interface SimResult {
    code: string;
    name: string;
    value: string;
    unit: string;
    type?: string;
    status?: string;
}

// A blood count by LOINC code, near the middle of an adult range.
export function bloodCount(jitter = Math.random): SimResult[] {
    const around = (mid: number, spread: number, decimals: number) => (mid + (jitter() - 0.5) * spread).toFixed(decimals);
    return [
        { code: '718-7', name: 'Hemoglobin', value: around(14, 2, 1), unit: 'g/dL' },
        { code: '789-8', name: 'Erythrocytes', value: around(4.7, 0.6, 2), unit: '×10¹²/L' },
        { code: '4544-3', name: 'Hematocrit', value: around(42, 4, 1), unit: '%' },
        { code: '787-2', name: 'MCV', value: around(90, 8, 1), unit: 'fL' },
        { code: '785-6', name: 'MCH', value: around(30, 3, 1), unit: 'pg' },
        { code: '786-4', name: 'MCHC', value: around(34, 2, 1), unit: 'g/dL' },
        { code: '777-3', name: 'Platelets', value: around(260, 120, 0), unit: '×10⁹/L' },
        { code: '6690-2', name: 'Leukocytes', value: around(7, 4, 1), unit: '×10⁹/L' },
    ];
}

let counter = 0;
export function oruMessage({
    sampleId,
    results,
    controlId = `SIM${Date.now().toString(36).toUpperCase()}${++counter}`,
    sentAt = hl7Now().slice(0, 14),
    test = 'CBC^Blood count^L',
    sender = 'SIMULATOR^LAB',
}: {
    sampleId: string;
    results: SimResult[];
    controlId?: string;
    sentAt?: string;
    test?: string;
    sender?: string;
}): string {
    const [app = 'SIMULATOR', facility = 'LAB'] = sender.split('^');
    return [
        `MSH|^~\\&|${app}|${facility}|SCOPEX|LAB|${sentAt}||ORU^R01^ORU_R01|${controlId}|P|2.5.1`,
        `OBR|1||${sampleId}|${test}`,
        ...results.map((r, i) => `OBX|${i + 1}|${r.type ?? 'NM'}|${r.code}^${r.name}^LN||${r.value}|${r.unit}|||||${r.status ?? 'F'}`),
    ].join('\r');
}

// Sends messages over a socket one at a time, each waiting for its
// acknowledgement. Returns the MSA-1 code of each (AA, AE, AR), or
// 'timeout' when none came.
export async function sendOver(socket: net.Socket, messages: string[], timeoutMs = 10_000): Promise<string[]> {
    const decoder = new MllpDecoder();
    const waiting: ((ack: string) => void)[] = [];
    const onData = (chunk: Buffer) => {
        for (const text of decoder.push(chunk)) {
            const msa = text.split('\r').find((s) => s.startsWith('MSA'));
            waiting.shift()?.(msa?.split('|')[1] ?? '?');
        }
    };
    socket.on('data', onData);
    const codes: string[] = [];
    try {
        for (const message of messages) {
            const ack = new Promise<string>((resolve) => {
                const timer = setTimeout(() => {
                    waiting.splice(waiting.indexOf(done), 1);
                    resolve('timeout');
                }, timeoutMs);
                function done(code: string) {
                    clearTimeout(timer);
                    resolve(code);
                }
                waiting.push(done);
            });
            socket.write(frameMllp(message));
            codes.push(await ack);
        }
    } finally {
        socket.off('data', onData);
    }
    return codes;
}

// As an analyzer that connects to the bridge.
export async function sendTo(host: string, port: number, messages: string[], timeoutMs?: number): Promise<string[]> {
    const socket = net.connect({ host, port });
    await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', reject);
    });
    try {
        return await sendOver(socket, messages, timeoutMs);
    } finally {
        socket.end();
    }
}

// As an analyzer the bridge connects to: waits for the bridge, then sends.
export async function sendWhenConnected(port: number, messages: string[], timeoutMs?: number): Promise<string[]> {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(port, resolve));
    try {
        const socket = await new Promise<net.Socket>((resolve) => server.once('connection', resolve));
        try {
            return await sendOver(socket, messages, timeoutMs);
        } finally {
            socket.end();
        }
    } finally {
        server.close();
    }
}
