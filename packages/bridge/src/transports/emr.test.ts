import { afterEach, describe, expect, test } from 'vitest';
import net from 'node:net';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { frameMllp, MllpDecoder } from '@scopex/shared/hl7/mllp';
import { readAck, sendMllp, writeExport } from './emr.ts';

// Results for EMRs: the ACK, sending over MLLP, and files. Synthetic data.
const ORU = 'MSH|^~\\&|SCOPEX|Lab|HIS|GEN|20261211100000||ORU^R01^ORU_R01|SX1|P|2.5.1\rPID|1||EMR-1^^^^MR||Wardley^Noor';
const ackFor = (id: string, code = 'AA', text = '') => `MSH|^~\\&|HIS|GEN|SCOPEX|Lab|20261211100001||ACK^R01|A1|P|2.5.1\rMSA|${code}|${id}${text ? `|${text}` : ''}`;

const servers: net.Server[] = [];
const dirs: string[] = [];
afterEach(() => {
    for (const s of servers.splice(0)) s.close();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// A fake EMR: answers each message with `answer(controlId)`, or never.
async function emr(answer: ((id: string) => string) | null) {
    const got: string[] = [];
    const server = net.createServer((socket) => {
        const decoder = new MllpDecoder();
        socket.on('data', (chunk) => {
            for (const m of decoder.push(chunk)) {
                got.push(m);
                const id = m.split('\r')[0]!.split('|')[9]!;
                if (answer) socket.write(frameMllp(answer(id)));
            }
        });
        socket.on('error', () => {});
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return { port: (server.address() as net.AddressInfo).port, got };
}

describe('the EMR’s ACK', () => {
    test('AA and CA accept; AE, AR, CE and CR refuse; another message’s ACK is no answer', () => {
        expect(readAck(ackFor('SX1'), 'SX1')).toEqual({ outcome: 'accepted', ackCode: 'AA', text: '' });
        expect(readAck(ackFor('SX1', 'CA'), 'SX1').outcome).toBe('accepted');
        expect(readAck(ackFor('SX1', 'AE', 'Unknown patient'), 'SX1')).toEqual({ outcome: 'rejected', ackCode: 'AE', text: 'Unknown patient' });
        expect(readAck(ackFor('SX1', 'AR'), 'SX1')).toMatchObject({ outcome: 'rejected', ackCode: 'AR' });
        expect(readAck(ackFor('SX9'), 'SX1')).toMatchObject({ outcome: 'failed' });
        expect(readAck('not hl7', 'SX1')).toMatchObject({ outcome: 'failed' });
        expect(readAck('MSH|^~\\&|HIS\rPID|1', 'SX1')).toMatchObject({ outcome: 'failed' });
    });
});

describe('sending over MLLP', () => {
    test('waits for the ACK naming the message', async () => {
        const fake = await emr((id) => ackFor(id));
        expect(await sendMllp('127.0.0.1', fake.port, ORU, 'SX1')).toEqual({ outcome: 'accepted', ackCode: 'AA', text: '' });
        expect(fake.got).toEqual([ORU]);
    });

    test('a refusal is passed on', async () => {
        const fake = await emr((id) => ackFor(id, 'AE', 'Unknown patient'));
        expect(await sendMllp('127.0.0.1', fake.port, ORU, 'SX1')).toMatchObject({ outcome: 'rejected', ackCode: 'AE' });
    });

    test('no answer in time, or no EMR at all, fails; only the second is “unreachable”', async () => {
        const silent = await emr(null);
        expect(await sendMllp('127.0.0.1', silent.port, ORU, 'SX1', { ackTimeoutMs: 200 })).toMatchObject({ outcome: 'failed', unreachable: false });
        const closed = net.createServer();
        await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
        const port = (closed.address() as net.AddressInfo).port;
        await new Promise((r) => closed.close(r));
        expect(await sendMllp('127.0.0.1', port, ORU, 'SX1')).toMatchObject({ outcome: 'failed', text: 'ECONNREFUSED', unreachable: true });
    });
});

describe('writing files', () => {
    test('a file per message, written whole, readable by the group', async () => {
        const dir = mkdtempSync(path.join(os.tmpdir(), 'scopex-export-'));
        dirs.push(dir);
        expect(await writeExport(dir, 'his/in', 'SX1', ORU)).toEqual({ outcome: 'accepted', ackCode: '', text: '' });
        const file = path.join(dir, 'his/in/SX1.hl7');
        expect(readFileSync(file, 'utf8')).toBe(`${ORU}\r`);
        expect(readdirSync(path.join(dir, 'his/in'))).toEqual(['SX1.hl7']);
        if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o640);
    });

    test('never outside the export folder', async () => {
        const dir = mkdtempSync(path.join(os.tmpdir(), 'scopex-export-'));
        dirs.push(dir);
        for (const folder of ['../x', 'a/../../x', '/etc', 'a//b', '.hidden/..', '']) {
            expect((await writeExport(dir, folder, 'SX1', ORU)).outcome, folder).toBe('rejected');
        }
        expect((await writeExport(dir, 'ok', '../SX1', ORU)).outcome).toBe('rejected');
        expect(readdirSync(dir)).toEqual([]);
    });
});
