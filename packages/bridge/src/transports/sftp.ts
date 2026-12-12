import { createHash } from 'node:crypto';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import posix from 'node:path/posix';
import { CONTROL_ID, HOST_KEY, SFTP_FOLDER, SFTP_USER } from '@scopex/shared/bridge/contract';
import type { SendOutcome } from './emr.ts';

// Results for an EMR as files on its SFTP server. The bridge logs in with
// its own SSH key (made on first start, kept in the data folder; only the
// public key is shown to Scopex) and talks only to a server whose host key
// matches the one saved in Scopex. Each file is written under a hidden
// temporary name, then renamed, so a program watching the folder never
// reads half a message.

// ssh2 is loaded only when it is needed.
const ssh2 = async () => (await import('ssh2')).default;

export interface SshKey {
    privateKey: string;
    // OpenSSH format, for the server's authorized_keys.
    publicKey: string;
}

const COMMENT = 'scopex-bridge';

// The bridge's SSH key: <dir>/ssh_key (0600), made the first time.
// A new Ed25519 key pair in OpenSSH format. ssh2's maker drops a leading
// zero byte about once in 300 keys, giving a key it can't read back, so a
// key is only taken once it reads back and signs.
export async function newEd25519Key(comment?: string): Promise<{ private: string; public: string }> {
    const { utils } = await ssh2();
    for (;;) {
        const made = utils.generateKeyPairSync('ed25519', comment ? { comment } : {});
        const parsed = utils.parseKey(made.private);
        const key = parsed instanceof Error ? null : Array.isArray(parsed) ? parsed[0] : parsed;
        const probe = Buffer.from('scopex');
        const sig = key?.sign(probe);
        if (key && sig && !(sig instanceof Error) && key.verify(probe, sig) === true) return made;
    }
}

export async function loadSshKey(dir: string): Promise<SshKey> {
    const { utils } = await ssh2();
    const file = path.join(dir, 'ssh_key');
    let privateKey: string;
    try {
        privateKey = readFileSync(file, 'utf8');
    } catch {
        const made = await newEd25519Key(COMMENT);
        try {
            writeFileSync(file, made.private, { mode: 0o600, flag: 'wx' });
            chmodSync(file, 0o600);
            writeFileSync(`${file}.pub`, `${made.public}\n`, { mode: 0o644 });
        } catch (err) {
            // Made by another process meanwhile: use that one.
            if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        }
        privateKey = readFileSync(file, 'utf8');
    }
    const parsed = utils.parseKey(privateKey);
    if (parsed instanceof Error) throw new Error(`the SSH key in ${file} can’t be read`);
    const key = Array.isArray(parsed) ? parsed[0]! : parsed;
    return { privateKey, publicKey: `${key.type} ${key.getPublicSSH().toString('base64')} ${COMMENT}` };
}

// A host key as ssh-keygen -l shows it.
export const fingerprint = (key: Buffer) => `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;

export interface SftpTarget {
    host: string;
    port: number;
    username: string;
    folder: string;
    hostKey: string;
}

const CONNECT_MS = 10_000;

// SFTP status codes (draft-ietf-secsh-filexfer).
const NO_SUCH_FILE = 2;
const PERMISSION_DENIED = 3;

export async function sendSftp(
    target: SftpTarget,
    controlId: string,
    hl7: string,
    { key, timeoutMs = 30_000, signal }: { key: SshKey | null; timeoutMs?: number; signal?: AbortSignal },
): Promise<SendOutcome> {
    const refuse = (text: string): SendOutcome => ({ outcome: 'rejected', ackCode: '', text });
    // Checked again here: they come from Scopex, but what this computer
    // connects to and writes is its own business.
    if (!SFTP_FOLDER.test(target.folder)) return refuse('Not an allowed folder name');
    if (!SFTP_USER.test(target.username)) return refuse('Not an allowed user name');
    if (!HOST_KEY.test(target.hostKey)) return refuse('The SFTP server’s host key isn’t set');
    if (!CONTROL_ID.test(controlId)) return refuse('Not an allowed file name');
    if (!key) return { outcome: 'failed', ackCode: '', text: 'this bridge has no SSH key' };
    const { Client } = await ssh2();
    const name = posix.join(target.folder, `${controlId}.hl7`);
    const tmp = posix.join(target.folder, `.${controlId}.hl7.tmp`);
    const data = Buffer.from(hl7.endsWith('\r') ? hl7 : `${hl7}\r`, 'utf8');

    return new Promise<SendOutcome>((resolve) => {
        const client = new Client();
        let connected = false;
        let seen = '';
        let done = false;
        const finish = (o: SendOutcome) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            client.end();
            resolve(o);
        };
        const fail = (text: string) => finish({ outcome: 'failed', ackCode: '', text: text.slice(0, 200), unreachable: !connected });
        const timer = setTimeout(() => fail(connected ? 'the SFTP server stopped answering' : 'could not connect in time'), timeoutMs);
        const onAbort = () => fail('stopped');
        signal?.addEventListener('abort', onAbort, { once: true });
        // A file the server won't take: a missing folder or no permission
        // won't fix itself by sending again.
        const sftpError = (err: Error & { code?: unknown }) => {
            if (err.code === NO_SUCH_FILE) return finish(refuse(`The SFTP server has no folder ${target.folder}`));
            if (err.code === PERMISSION_DENIED) return finish(refuse(`The SFTP server doesn’t let ${target.username} write in ${target.folder}`));
            fail(`SFTP: ${err.message}`);
        };

        client.on('connect', () => {
            connected = true;
        });
        client.on('error', (err: Error & { level?: string; code?: string }) => {
            if (seen && seen !== target.hostKey) return finish(refuse(`The SFTP server’s host key is ${seen}, not the one saved in Scopex`));
            if (err.level === 'client-authentication') return finish(refuse(`The SFTP server didn’t accept the bridge’s key for ${target.username}`));
            fail(err.code ?? err.message);
        });
        client.on('close', () => fail('the SFTP server closed the connection'));
        client.on('ready', () => {
            client.sftp((err, sftp) => {
                if (err) return fail(`SFTP: ${err.message}`);
                sftp.writeFile(tmp, data, { mode: 0o640 }, (werr) => {
                    if (werr) return sftpError(werr);
                    sftp.rename(tmp, name, (rerr) => {
                        if (!rerr) return finish({ outcome: 'accepted', ackCode: '', text: '' });
                        // Already there: written before, but the answer
                        // never reached Scopex. Plain SFTP won't rename
                        // over a file.
                        sftp.stat(name, (serr) => {
                            sftp.unlink(tmp, () => (serr ? sftpError(rerr) : finish({ outcome: 'accepted', ackCode: '', text: '' })));
                        });
                    });
                });
            });
        });
        client.connect({
            host: target.host,
            port: target.port,
            username: target.username,
            privateKey: key.privateKey,
            readyTimeout: CONNECT_MS,
            hostVerifier: (hostKey: Buffer) => {
                seen = fingerprint(hostKey);
                return seen === target.hostKey;
            },
        });
    });
}
