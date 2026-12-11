import { afterEach, describe, expect, test } from 'vitest';
import net from 'node:net';
import { fakePrinter, labelCount } from '../simulator.ts';
import { printError, sendRaw } from './printer.ts';

const servers: net.Server[] = [];
const sockets: net.Socket[] = [];
afterEach(async () => {
    for (const s of sockets.splice(0)) s.destroy();
    await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});
const portOf = (s: net.Server) => (s.address() as net.AddressInfo).port;

describe('sending ZPL to a printer', () => {
    test('the printer gets every byte, UTF-8', async () => {
        const jobs: string[] = [];
        const printer = await fakePrinter(0, (z) => jobs.push(z));
        servers.push(printer);
        const zpl = `^XA^FDZoë${'x'.repeat(200_000)}^FS^XZ\n^XA^XZ`;
        await sendRaw('127.0.0.1', portOf(printer), zpl);
        await new Promise((r) => setTimeout(r, 50));
        expect(jobs).toEqual([zpl]);
        expect(labelCount(jobs[0]!)).toBe(2);
    });

    test('a printer that keeps its side open still counts as sent', async () => {
        let got = '';
        // allowHalfOpen: it never closes its side.
        const printer = net.createServer({ allowHalfOpen: true }, (s) => {
            sockets.push(s);
            s.on('data', (c) => (got += c.toString()));
        });
        servers.push(printer);
        await new Promise<void>((r) => printer.listen(0, '127.0.0.1', r));
        await sendRaw('127.0.0.1', portOf(printer), '^XA^XZ');
        expect(got).toBe('^XA^XZ');
    }, 10_000);

    test('no printer there: the error says why, without the labels', async () => {
        const free = await fakePrinter(0, () => {});
        const port = portOf(free);
        await new Promise((r) => free.close(r));
        const err = await sendRaw('127.0.0.1', port, '^XA^FDSECRET^FS^XZ').catch((e) => e);
        expect(printError(err)).toBe('ECONNREFUSED');
    });

    test('stopping the bridge stops a send', async () => {
        // A server that never reads keeps the connection hanging.
        const sink = net.createServer((s) => {
            sockets.push(s);
            s.pause();
        });
        servers.push(sink);
        await new Promise<void>((r) => sink.listen(0, '127.0.0.1', r));
        const stop = new AbortController();
        const sending = sendRaw('127.0.0.1', portOf(sink), 'x'.repeat(50_000_000), { signal: stop.signal });
        setTimeout(() => stop.abort(), 100);
        await expect(sending).rejects.toThrow('stopped');
    }, 10_000);
});
