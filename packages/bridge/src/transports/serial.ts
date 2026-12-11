import type { Duplex } from 'node:stream';
import type { Transport } from '@scopex/shared/bridge/contract';
import type { Link, State } from './tcp.ts';

// An RS-232 port on the bridge computer. serialport is loaded only when an
// instrument uses one, so a TCP-only bridge never loads its native code. A
// port that fails or is unplugged is opened again every 5 seconds.

type SerialTransport = Extract<Transport, { kind: 'serial' }>;
export interface SerialPortLike extends Duplex {
    open(callback: (err: Error | null) => void): void;
    close(callback?: (err: Error | null) => void): void;
    readonly isOpen: boolean;
}
export type SerialPortClass = new (options: {
    path: string;
    baudRate: number;
    dataBits: 7 | 8;
    parity: 'none' | 'even' | 'odd';
    stopBits: 1 | 2;
    autoOpen: false;
}) => SerialPortLike;

const REOPEN_MS = 5_000;

async function loadSerialPort(): Promise<SerialPortClass> {
    const mod = await import('serialport');
    return mod.SerialPort as unknown as SerialPortClass;
}

export function serialLink(t: SerialTransport, onStream: (port: SerialPortLike) => void, onState: (s: State) => void, PortClass?: SerialPortClass): Link {
    let closed = false;
    let port: SerialPortLike | null = null;
    let timer: NodeJS.Timeout | null = null;

    const retry = () => {
        if (closed || timer) return;
        timer = setTimeout(() => {
            timer = null;
            void open();
        }, REOPEN_MS);
    };

    const open = async () => {
        if (closed) return;
        onState({ state: 'connecting', detail: '' });
        let Port: SerialPortClass;
        try {
            Port = PortClass ?? (await loadSerialPort());
        } catch {
            onState({ state: 'unsupported', detail: 'serial ports aren’t available on this bridge' });
            return;
        }
        if (closed) return;
        const p = new Port({ path: t.path, baudRate: t.baudRate, dataBits: t.dataBits, parity: t.parity, stopBits: t.stopBits, autoOpen: false });
        port = p;
        p.on('error', (err: Error) => onState({ state: 'error', detail: err.message.slice(0, 200) }));
        p.on('close', () => {
            if (closed) return;
            onState({ state: 'disconnected', detail: '' });
            retry();
        });
        p.open((err) => {
            if (err) {
                onState({ state: 'error', detail: err.message.slice(0, 200) });
                retry();
                return;
            }
            onState({ state: 'connected', detail: '' });
            onStream(p);
        });
    };
    void open();

    return {
        close: () =>
            new Promise<void>((resolve) => {
                closed = true;
                if (timer) clearTimeout(timer);
                if (port?.isOpen) port.close(() => resolve());
                else resolve();
            }),
    };
}
