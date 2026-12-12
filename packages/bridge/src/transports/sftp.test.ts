import { afterEach, describe, expect, test } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadSshKey, newEd25519Key, sendSftp, type SftpTarget } from './sftp.ts';
import ssh2 from 'ssh2';
import { fakeSftp } from '../fakeSftp.ts';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
    while (cleanup.length) await cleanup.pop()!();
});

function tempDir() {
    const dir = mkdtempSync(path.join(tmpdir(), 'scopex-sftp-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

// Synthetic only.
const HL7 = 'MSH|^~\\&|SCOPEX|LAB|EMR|HOSP|20261212||ORU^R01|C1|P|2.5.1\rPID|1||T1^^^^MR||Test^Eve';

async function setup({ authorize = true } = {}) {
    const bridgeDir = tempDir();
    const key = await loadSshKey(bridgeDir);
    const files = tempDir();
    mkdirSync(path.join(files, 'inbox'));
    const server = await fakeSftp(0, files, authorize ? { authorizedKey: key.publicKey, user: 'lab' } : { authorizedKey: (await loadSshKey(tempDir())).publicKey });
    cleanup.push(() => server.close());
    const target: SftpTarget = { host: '127.0.0.1', port: server.port, username: 'lab', folder: '/inbox', hostKey: server.hostKey };
    return { bridgeDir, key, files, server, target };
}

describe('the bridge’s SSH key', () => {
    // ssh2 makes an unreadable key about once in 300: never hand one out.
    test('every new key reads back', async () => {
        for (let i = 0; i < 1500; i++) {
            const made = await newEd25519Key();
            expect(ssh2.utils.parseKey(made.private)).not.toBeInstanceOf(Error);
        }
    }, 30000);

    test('made once, private key 0600, the same on the next start', async () => {
        const dir = tempDir();
        const first = await loadSshKey(dir);
        expect(first.publicKey).toMatch(/^ssh-ed25519 [A-Za-z0-9+/]{68} scopex-bridge$/);
        expect(statSync(path.join(dir, 'ssh_key')).mode & 0o777).toBe(0o600);
        expect((await loadSshKey(dir)).publicKey).toBe(first.publicKey);
    });
});

describe('results as files on an SFTP server', () => {
    test('written under a hidden name, then renamed; sending it again is accepted', async () => {
        const { key, files, target } = await setup();
        expect(await sendSftp(target, 'C1', HL7, { key })).toEqual({ outcome: 'accepted', ackCode: '', text: '' });
        expect(readdirSync(path.join(files, 'inbox'))).toEqual(['C1.hl7']);
        expect(readFileSync(path.join(files, 'inbox', 'C1.hl7'), 'utf8')).toBe(`${HL7}\r`);
        // The answer never reached Scopex, so it comes again.
        expect((await sendSftp(target, 'C1', HL7, { key })).outcome).toBe('accepted');
        expect(readdirSync(path.join(files, 'inbox'))).toEqual(['C1.hl7']);
    });

    test('a server whose host key differs is never logged in to', async () => {
        const { key, files, target } = await setup();
        const other = await setup();
        const res = await sendSftp({ ...target, hostKey: other.server.hostKey }, 'C2', HL7, { key });
        expect(res.outcome).toBe('rejected');
        expect(res.text).toMatch(/host key is SHA256:.*not the one saved/);
        expect(existsSync(path.join(files, 'inbox', 'C2.hl7'))).toBe(false);
    });

    test('a server that doesn’t accept the bridge’s key, or a wrong user: refused, not retried', async () => {
        const wrongKey = await setup({ authorize: false });
        expect(await sendSftp(wrongKey.target, 'C3', HL7, { key: wrongKey.key })).toMatchObject({ outcome: 'rejected', text: expect.stringMatching(/didn’t accept the bridge’s key/) });
        const { key, target } = await setup();
        expect((await sendSftp({ ...target, username: 'someone' }, 'C3', HL7, { key })).outcome).toBe('rejected');
    });

    test('a missing folder is refused; nothing listening is unreachable', async () => {
        const { key, target } = await setup();
        expect(await sendSftp({ ...target, folder: '/nowhere' }, 'C4', HL7, { key })).toMatchObject({ outcome: 'rejected', text: 'The SFTP server has no folder /nowhere' });
        const closed = net.createServer();
        await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
        const port = (closed.address() as net.AddressInfo).port;
        await new Promise((r) => closed.close(r));
        expect(await sendSftp({ ...target, port }, 'C4', HL7, { key })).toMatchObject({ outcome: 'failed', unreachable: true });
    });

    test('folder, user and file names are checked again on the bridge', async () => {
        const { key, target } = await setup();
        for (const bad of [{ folder: '/inbox/../etc' }, { folder: '../x' }, { username: 'a b' }, { hostKey: 'none' }]) {
            expect((await sendSftp({ ...target, ...bad }, 'C5', HL7, { key })).outcome).toBe('rejected');
        }
        expect((await sendSftp(target, '../C5', HL7, { key })).outcome).toBe('rejected');
    });
});
