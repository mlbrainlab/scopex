import { closeSync, existsSync, fstatSync, mkdirSync, openSync, renameSync, statSync, unlinkSync, writeSync, type Stats } from 'node:fs';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { fingerprint, newEd25519Key } from './transports/sftp.ts';

// A small SFTP server for tests and the simulator: files land in dir. It
// lets in the SSH key given (else any key, with a valid signature), and
// does only what an upload needs: open, write, close, stat, rename, remove.
// Its host key is made fresh each time it starts.

export interface FakeSftp {
    port: number;
    // Its host key, as Scopex asks for it.
    hostKey: string;
    close(): Promise<void>;
}

export async function fakeSftp(port: number, dir: string, { authorizedKey, host = '127.0.0.1', user, onFile }: { authorizedKey?: string; host?: string; user?: string; onFile?: (name: string) => void } = {}): Promise<FakeSftp> {
    const { Server, utils } = (await import('ssh2')).default;
    const { STATUS_CODE, flagsToString } = utils.sftp;
    const hostKey = (await newEd25519Key()).private;
    const hostPub = utils.parseKey(hostKey);
    if (hostPub instanceof Error) throw hostPub;
    const allowed = authorizedKey ? utils.parseKey(authorizedKey) : null;
    if (allowed instanceof Error) throw allowed;
    const root = path.resolve(dir);
    mkdirSync(root, { recursive: true });
    // A path on the server, inside dir; null for anything outside it.
    const local = (p: string) => {
        const full = path.resolve(root, `.${path.posix.resolve('/', p)}`);
        return full === root || full.startsWith(root + path.sep) ? full : null;
    };
    const attrs = (s: Stats) => ({ mode: s.mode, uid: s.uid, gid: s.gid, size: s.size, atime: Math.floor(s.atimeMs / 1000), mtime: Math.floor(s.mtimeMs / 1000) });
    const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

    const server = new Server({ hostKeys: [hostKey] }, (client) => {
        client.on('authentication', (ctx) => {
            if (ctx.method !== 'publickey' || (user && ctx.username !== user)) return ctx.reject(['publickey']);
            const key = allowed ? (Array.isArray(allowed) ? allowed[0]! : allowed) : null;
            if (key && (ctx.key.algo !== key.type || !same(ctx.key.data, key.getPublicSSH()))) return ctx.reject(['publickey']);
            if (ctx.signature) {
                const check = key ?? utils.parseKey(ctx.key.data);
                if (check instanceof Error || (Array.isArray(check) ? check[0] : check)!.verify(ctx.blob!, ctx.signature, ctx.hashAlgo) !== true) return ctx.reject(['publickey']);
            }
            ctx.accept();
        });
        client.on('error', () => {});
        client.on('ready', () => {
            client.on('session', (accept) => {
                accept().on('sftp', (acceptSftp) => {
                    const sftp = acceptSftp();
                    const handles = new Map<number, { fd: number; name: string }>();
                    let next = 1;
                    const handleOf = (b: Buffer) => handles.get(b.length === 4 ? b.readUInt32BE(0) : -1);
                    const errno = (err: unknown) => ((err as NodeJS.ErrnoException).code === 'ENOENT' ? STATUS_CODE.NO_SUCH_FILE : (err as NodeJS.ErrnoException).code === 'EACCES' ? STATUS_CODE.PERMISSION_DENIED : STATUS_CODE.FAILURE);
                    sftp.on('OPEN', (id, filename, flags) => {
                        const file = local(filename);
                        if (!file) return sftp.status(id, STATUS_CODE.PERMISSION_DENIED);
                        try {
                            const fd = openSync(file, flagsToString(flags) ?? 'r', 0o640);
                            const h = Buffer.alloc(4);
                            h.writeUInt32BE(next);
                            handles.set(next++, { fd, name: file });
                            sftp.handle(id, h);
                        } catch (err) {
                            sftp.status(id, errno(err));
                        }
                    });
                    sftp.on('WRITE', (id, handle, offset, data) => {
                        const h = handleOf(handle);
                        if (!h) return sftp.status(id, STATUS_CODE.FAILURE);
                        writeSync(h.fd, data, 0, data.length, offset);
                        sftp.status(id, STATUS_CODE.OK);
                    });
                    sftp.on('FSTAT', (id, handle) => {
                        const h = handleOf(handle);
                        if (!h) return sftp.status(id, STATUS_CODE.FAILURE);
                        sftp.attrs(id, attrs(fstatSync(h.fd)));
                    });
                    sftp.on('FSETSTAT', (id) => sftp.status(id, STATUS_CODE.OK));
                    sftp.on('SETSTAT', (id) => sftp.status(id, STATUS_CODE.OK));
                    sftp.on('CLOSE', (id, handle) => {
                        const n = handle.length === 4 ? handle.readUInt32BE(0) : -1;
                        const h = handles.get(n);
                        if (!h) return sftp.status(id, STATUS_CODE.FAILURE);
                        closeSync(h.fd);
                        handles.delete(n);
                        sftp.status(id, STATUS_CODE.OK);
                    });
                    const stat = (id: number, p: string) => {
                        const file = local(p);
                        try {
                            if (!file) throw Object.assign(new Error(), { code: 'ENOENT' });
                            sftp.attrs(id, attrs(statSync(file)));
                        } catch (err) {
                            sftp.status(id, errno(err));
                        }
                    };
                    sftp.on('STAT', stat);
                    sftp.on('LSTAT', stat);
                    sftp.on('REALPATH', (id, p) => sftp.name(id, [{ filename: path.posix.resolve('/', p), longname: '', attrs: {} as never }]));
                    sftp.on('RENAME', (id, from, to) => {
                        const a = local(from);
                        const b = local(to);
                        // Like most servers: no renaming over a file.
                        if (!a || !b || existsSync(b)) return sftp.status(id, STATUS_CODE.FAILURE);
                        try {
                            renameSync(a, b);
                            onFile?.(path.relative(root, b));
                            sftp.status(id, STATUS_CODE.OK);
                        } catch (err) {
                            sftp.status(id, errno(err));
                        }
                    });
                    sftp.on('REMOVE', (id, p) => {
                        const file = local(p);
                        try {
                            if (!file) throw Object.assign(new Error(), { code: 'ENOENT' });
                            unlinkSync(file);
                            sftp.status(id, STATUS_CODE.OK);
                        } catch (err) {
                            sftp.status(id, errno(err));
                        }
                    });
                });
            });
        });
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve());
    });
    const pub = Array.isArray(hostPub) ? hostPub[0]! : hostPub;
    return {
        port: (server.address() as { port: number }).port,
        hostKey: fingerprint(pub.getPublicSSH()),
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}
