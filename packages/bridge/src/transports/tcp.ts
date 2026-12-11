import net from 'node:net';
import type { InstrumentState } from '@scopex/shared/bridge/contract';

// TCP links to analyzers. tcp-server: the bridge listens and the analyzer
// connects in (the usual setup). tcp-client: the bridge connects out to the
// analyzer, and connects again whenever the link drops.

export type State = Pick<InstrumentState, 'state' | 'detail'>;
export interface Link {
    close(): Promise<void>;
}
type OnSocket = (socket: net.Socket) => void;
type OnState = (state: State) => void;

const KEEPALIVE_MS = 30_000;

function prepare(socket: net.Socket) {
    socket.setKeepAlive(true, KEEPALIVE_MS);
    socket.setNoDelay(true);
}

export function tcpServer({ host, port }: { host: string; port: number }, onSocket: OnSocket, onState: OnState): Link {
    const sockets = new Set<net.Socket>();
    const report = () => onState(sockets.size ? { state: 'connected', detail: '' } : { state: 'listening', detail: '' });
    const server = net.createServer((socket) => {
        prepare(socket);
        sockets.add(socket);
        report();
        socket.on('close', () => {
            sockets.delete(socket);
            report();
        });
        socket.on('error', () => socket.destroy());
        onSocket(socket);
    });
    server.on('error', (err: NodeJS.ErrnoException) => onState({ state: 'error', detail: err.code === 'EADDRINUSE' ? `port ${port} is already in use` : (err.code ?? err.message).slice(0, 200) }));
    server.listen({ host: host || undefined, port }, report);
    return {
        close: () =>
            new Promise<void>((resolve) => {
                for (const s of sockets) s.destroy();
                server.close(() => resolve());
            }),
    };
}

export function tcpClient({ host, port }: { host: string; port: number }, onSocket: OnSocket, onState: OnState): Link {
    let closed = false;
    let socket: net.Socket | null = null;
    let timer: NodeJS.Timeout | null = null;
    let delay = 1000;
    const connect = () => {
        if (closed) return;
        onState({ state: 'connecting', detail: '' });
        const s = net.connect({ host, port });
        socket = s;
        s.on('connect', () => {
            delay = 1000;
            prepare(s);
            onState({ state: 'connected', detail: '' });
            onSocket(s);
        });
        s.on('error', (err: NodeJS.ErrnoException) => onState({ state: 'error', detail: (err.code ?? err.message).slice(0, 200) }));
        s.on('close', () => {
            if (closed) return;
            onState({ state: 'disconnected', detail: '' });
            timer = setTimeout(connect, delay);
            delay = Math.min(delay * 2, 30_000);
        });
    };
    connect();
    return {
        close: async () => {
            closed = true;
            if (timer) clearTimeout(timer);
            socket?.destroy();
        },
    };
}
