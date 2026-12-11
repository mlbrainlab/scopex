import net from 'node:net';
import { MllpDecoder, frameMllp } from '@scopex/shared/hl7/mllp';
import { buildAck, hl7Now, type AckCode } from '@scopex/shared/hl7/ack';
import { parseMessage } from '@scopex/shared/hl7/message';
import { astmNow, fieldOf, parseAstm, repeatsOf } from '@scopex/shared/astm/records';
import { AstmLink, type ByteStream } from './astm/link.ts';

// An analyzer for development and tests: it sends HL7 result messages
// (ORU^R01) over MLLP, or ASTM results and host queries, with synthetic
// values, and reads the acknowledgements and answers.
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

export interface SimPatient {
    mrn: string;
    family: string;
    given: string;
    // YYYYMMDD
    dob: string;
    sex: 'F' | 'M' | 'O' | 'U';
}

// An order as an EMR sends it (ORM^O01): one ORC/OBR pair per test.
// control: NW to order, CA to cancel.
export function ormMessage({
    patient,
    tests,
    control = 'NW',
    urgent = false,
    controlId = `EMR${Date.now().toString(36).toUpperCase()}${++counter}`,
    sentAt = hl7Now().slice(0, 14),
    sender = 'SIMEMR^HOSPITAL',
}: {
    patient: SimPatient;
    tests: { placer: string; code: string }[];
    control?: 'NW' | 'CA';
    urgent?: boolean;
    controlId?: string;
    sentAt?: string;
    sender?: string;
}): string {
    const [app = 'SIMEMR', facility = 'HOSPITAL'] = sender.split('^');
    return [
        `MSH|^~\\&|${app}|${facility}|SCOPEX|LAB|${sentAt}||ORM^O01^ORM_O01|${controlId}|P|2.5.1`,
        `PID|1||${patient.mrn}^^^${facility}^MR||${patient.family}^${patient.given}||${patient.dob}|${patient.sex}`,
        'PV1|1|O',
        ...tests.flatMap((t, i) => [
            `ORC|${control}|${t.placer}|||||^^^^^${urgent ? 'S' : 'R'}||${sentAt}|||SIM1^Doctor^Demo`,
            `OBR|${i + 1}|${t.placer}||${t.code}^${t.code}^L|||${sentAt}`,
        ]),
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

// An HL7 host query (IHE LAW): which tests to run for this specimen.
export function qbpMessage(sampleId: string, { id = `Q${Date.now()}`, sender = 'SIMULATOR^LAB' } = {}): string {
    const [app, facility] = sender.split('^');
    return [`MSH|^~\\&|${app}|${facility}|SCOPEX|LIS|${hl7Now()}||QBP^Q11^QBP_Q11|${id}|P|2.5.1`, `QPD|WOS^Work Order Step^IHE_LABTF|${id}|${sampleId}`, 'RCP|I||R'].join('\r');
}

// What the work order an analyzer got asks for: the specimen and the tests.
export function workOrderOf(oml: string): { sampleId: string; tests: string[]; priority: string } {
    const lines = oml.split('\r');
    const field = (l: string, n: number) => l.split('|')[n] ?? '';
    return {
        sampleId: field(lines.find((l) => l.startsWith('SPM|')) ?? '', 2),
        tests: lines.filter((l) => l.startsWith('OBR|')).map((l) => field(l, 4).split('^')[0]!),
        priority: field(lines.find((l) => l.startsWith('TQ1|')) ?? '', 9),
    };
}

// Asks over HL7: sends the query, then collects the answer (RSP^K11) and
// any work orders (OML^O33) until none comes for a moment, answering each
// work order with ORL^O34 as an analyzer does.
export async function hl7Query(host: string, port: number, sampleId: string, { quietMs = 700, timeoutMs = 10_000 } = {}): Promise<{ status: string; orders: string[] }> {
    const socket = net.connect({ host, port });
    await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', reject);
    });
    const decoder = new MllpDecoder();
    const got: string[] = [];
    try {
        return await new Promise((resolve) => {
            let quiet: NodeJS.Timeout | undefined;
            const finish = () => {
                clearTimeout(quiet);
                clearTimeout(overall);
                const rsp = got.find((m) => m.includes('|RSP^K11'));
                const qak = rsp?.split('\r').find((l) => l.startsWith('QAK|'));
                resolve({ status: qak?.split('|')[2] ?? (rsp ? '?' : 'timeout'), orders: got.filter((m) => m.includes('|OML^O33')) });
            };
            const overall = setTimeout(finish, timeoutMs);
            socket.on('data', (chunk: Buffer) => {
                for (const text of decoder.push(chunk)) {
                    got.push(text);
                    if (text.includes('|OML^O33')) {
                        const msh = parseMessage(text);
                        socket.write(frameMllp(buildAck(msh, { code: 'AA', controlId: `ORL${Date.now()}` }).replace('|ACK^O33', '|ORL^O34^ORL_O34')));
                    }
                    clearTimeout(quiet);
                    quiet = setTimeout(finish, quietMs);
                }
            });
            socket.write(frameMllp(qbpMessage(sampleId)));
        });
    } finally {
        socket.end();
    }
}

// ---------- ASTM ----------

// ASTM analyzers usually write powers of ten in ASCII.
const asciiUnit = (unit: string) => unit.replace('×10¹²', '10*12').replace('×10⁹', '10*9');

// An ASTM E1394 result message: header, patient, order, results,
// terminator. qc marks a quality-control sample (action code Q).
export function astmResults({ sampleId, results, qc = false, sentAt = astmNow(), test = 'CBC' }: { sampleId: string; results: SimResult[]; qc?: boolean; sentAt?: string; test?: string }): string {
    return [
        `H|\\^&|||SIMULATOR^1.0|||||||P|LIS2-A2|${sentAt}`,
        'P|1',
        `O|1|${sampleId}||^^^${test}|R||||||${qc ? 'Q' : 'N'}||||||||||||||F`,
        ...results.map((r, i) => `R|${i + 1}|^^^${r.code}|${r.value}|${asciiUnit(r.unit)}||||${r.status ?? 'F'}||||${sentAt}`),
        'L|1|N',
    ].join('\r');
}

// A host query: which tests to run for these tubes?
export function astmQuery(sampleIds: string[], sentAt = astmNow()): string {
    return [`H|\\^&|||SIMULATOR^1.0|||||||P|LIS2-A2|${sentAt}`, `Q|1|${sampleIds.map((id) => `^${id}`).join('\\')}||ALL||||||||O`, 'L|1|N'].join('\r');
}

// The tests a host-query answer asks for, per tube.
export function astmOrdersIn(answer: string): { sampleId: string; tests: string[]; reportType: string }[] {
    const { delimiters: d, records } = parseAstm(answer);
    return records.filter((r) => r.type === 'O').map((o) => ({ sampleId: fieldOf(o, 3, d), tests: repeatsOf(o, 5, d).map((c) => c[3] ?? '').filter(Boolean), reportType: fieldOf(o, 26, d) }));
}

const quiet = { info: () => {}, warn: () => {} };

// Plays an ASTM analyzer on a connected stream: sends each message, then
// waits for `answers` messages from the bridge (host-query answers).
export async function astmExchange(stream: ByteStream, messages: string[], { answers = 0, timeoutMs = 30_000 } = {}): Promise<{ delivered: boolean[]; received: string[] }> {
    const received: string[] = [];
    const delivered: boolean[] = [];
    let notify = () => {};
    const link = new AstmLink(stream, {
        log: quiet,
        onMessage: (text) => {
            received.push(text);
            notify();
            return true;
        },
        onSent: (_m, ok) => {
            delivered.push(ok);
            notify();
        },
    });
    const until = (done: () => boolean) =>
        new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('the bridge didn’t answer in time')), timeoutMs);
            const check = () => {
                if (!done()) return;
                clearTimeout(timer);
                resolve();
            };
            notify = check;
            check();
        });
    try {
        for (const [i, m] of messages.entries()) {
            link.send(m);
            await until(() => delivered.length > i);
        }
        await until(() => received.length >= answers);
        // Let the bridge's EOT after its answer arrive.
        await new Promise((r) => setTimeout(r, 50));
    } finally {
        link.close();
    }
    return { delivered, received };
}

// As an ASTM analyzer that connects to the bridge.
export async function astmTo(host: string, port: number, messages: string[], options?: { answers?: number; timeoutMs?: number }) {
    const socket = net.connect({ host, port });
    await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', reject);
    });
    try {
        return await astmExchange(socket, messages, options);
    } finally {
        socket.end();
    }
}

// As an ASTM analyzer the bridge connects to.
export async function astmWhenConnected(port: number, messages: string[], options?: { answers?: number; timeoutMs?: number }) {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(port, resolve));
    try {
        const socket = await new Promise<net.Socket>((resolve) => server.once('connection', resolve));
        try {
            return await astmExchange(socket, messages, options);
        } finally {
            socket.end();
        }
    } finally {
        server.close();
    }
}

// ---------- A label printer ----------

// Plays a ZPL printer on its raw port: takes whatever arrives on each
// connection and hands it over when the sender closes. Like a real one it
// sends nothing back.
export async function fakePrinter(port: number, onJob: (zpl: string) => void, host = '127.0.0.1'): Promise<net.Server> {
    const server = net.createServer((socket) => {
        const chunks: Buffer[] = [];
        socket.on('data', (c) => chunks.push(c));
        socket.on('end', () => {
            onJob(Buffer.concat(chunks).toString('utf8'));
            socket.end();
        });
        socket.on('error', () => {});
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, resolve);
    });
    return server;
}

// A hospital EMR taking results: each ORU^R01 the bridge sends is passed to
// onMessage and answered with `answer` (AA unless told otherwise; null
// answers nothing, as an EMR that hangs).
export async function fakeEmr(
    port: number,
    onMessage: (hl7: string) => void,
    { answer = () => 'AA', host = '127.0.0.1' }: { answer?: (hl7: string) => AckCode | null; host?: string } = {},
): Promise<net.Server> {
    const server = net.createServer((socket) => {
        const decoder = new MllpDecoder();
        socket.on('data', (chunk) => {
            for (const text of decoder.push(chunk)) {
                onMessage(text);
                const code = answer(text);
                if (!code) continue;
                try {
                    socket.write(frameMllp(buildAck(parseMessage(text), { code, text: code === 'AA' ? '' : 'Refused by the simulator', controlId: `EMR${Date.now()}` })));
                } catch {
                    // Not HL7: no answer.
                }
            }
        });
        socket.on('error', () => {});
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, resolve);
    });
    return server;
}

// How many labels a ZPL job holds.
export const labelCount = (zpl: string) => zpl.match(/\^XA/g)?.length ?? 0;
