import net from 'node:net';

// Sends a print job to a label printer's raw port (9100 on Zebra printers).
// The printer sends nothing back, so success means every byte was handed to
// the network and the connection closed without an error. Whether a label
// actually came out (paper, ribbon) is not known here.

const CONNECT_MS = 10_000;
// After sending, how long to wait for the printer to close its side.
const CLOSE_GRACE_MS = 3_000;

export function sendRaw(host: string, port: number, data: string, { timeoutMs = 30_000, signal }: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new Error('stopped'));
        const socket = net.connect({ host, port });
        let settled = false;
        let sent = false;
        let grace: NodeJS.Timeout | undefined;
        const connectTimer = setTimeout(() => finish(Object.assign(new Error('connection timed out'), { code: 'ETIMEDOUT' })), CONNECT_MS);
        const timer = setTimeout(() => finish(Object.assign(new Error('timed out while sending'), { code: 'ETIMEDOUT' })), timeoutMs);
        const onAbort = () => finish(new Error('stopped'));
        signal?.addEventListener('abort', onAbort, { once: true });

        function finish(err?: Error) {
            if (settled) return;
            settled = true;
            clearTimeout(connectTimer);
            clearTimeout(timer);
            clearTimeout(grace);
            signal?.removeEventListener('abort', onAbort);
            socket.destroy();
            if (err) reject(err);
            else resolve();
        }

        socket.on('connect', () => {
            clearTimeout(connectTimer);
            socket.end(data, 'utf8');
        });
        // All of it written: the printer may keep its side open, so don't wait long.
        socket.on('finish', () => {
            sent = true;
            grace = setTimeout(() => finish(), CLOSE_GRACE_MS);
        });
        socket.on('data', () => {});
        socket.on('error', (err) => finish(err));
        socket.on('close', (hadError) => finish(!hadError && sent ? undefined : new Error('the printer closed the connection early')));
    });
}

// An error's short text for Scopex and the log: a code such as ECONNREFUSED.
export function printError(err: unknown): string {
    const e = err as { code?: string; message?: string };
    return (e.code ?? e.message ?? String(err)).slice(0, 200);
}
