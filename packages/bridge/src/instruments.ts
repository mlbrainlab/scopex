import type { InstrumentConfig, InstrumentState } from '@scopex/shared/bridge/contract';
import { tcpClient, tcpServer, type Link, type State } from './transports/tcp.ts';
import { hl7Session } from './drivers/hl7.ts';
import type { Queue } from './queue.ts';
import type { Log } from './log.ts';

// Runs one link per active instrument, and starts, stops or restarts links
// as the configuration from Scopex changes.

interface Running {
    key: string;
    link: Link;
    state: InstrumentState;
}

export class Instruments {
    private readonly running = new Map<string, Running>();
    private readonly queue: Queue;
    private readonly log: Log;
    private readonly onQueued: () => void;

    constructor(queue: Queue, log: Log, onQueued: () => void) {
        this.queue = queue;
        this.log = log;
        this.onQueued = onQueued;
    }

    async apply(instruments: InstrumentConfig[]) {
        const wanted = new Map(instruments.filter((i) => i.active).map((i) => [i.id, i]));
        for (const [id, run] of this.running) {
            const next = wanted.get(id);
            if (!next || keyOf(next) !== run.key) {
                await run.link.close();
                this.running.delete(id);
                this.log.info({ instrument: id }, 'instrument stopped');
            }
        }
        for (const [id, config] of wanted) {
            if (!this.running.has(id)) this.start(config);
        }
    }

    private start(config: InstrumentConfig) {
        const state: InstrumentState = { id: config.id, state: 'connecting', detail: '', since: new Date().toISOString() };
        const onState = (s: State) => {
            if (s.state !== state.state || s.detail !== state.detail) {
                Object.assign(state, s, { since: new Date().toISOString() });
                this.log.info({ instrument: config.id, state: s.state, detail: s.detail }, 'instrument connection');
            }
        };
        const onSocket = (socket: import('node:net').Socket) => hl7Session(socket, { instrumentId: config.id, queue: this.queue, log: this.log, onQueued: this.onQueued });
        const t = config.transport;
        const link = t.kind === 'tcp-server' ? tcpServer({ host: t.host, port: t.port }, onSocket, onState) : tcpClient({ host: t.host, port: t.port }, onSocket, onState);
        this.running.set(config.id, { key: keyOf(config), link, state });
        this.log.info({ instrument: config.id, transport: t.kind, port: t.port }, 'instrument started');
    }

    states(): InstrumentState[] {
        return [...this.running.values()].map((r) => ({ ...r.state }));
    }

    async stop() {
        await Promise.all([...this.running.values()].map((r) => r.link.close()));
        this.running.clear();
    }
}

const keyOf = (i: InstrumentConfig) => JSON.stringify([i.driver, i.transport]);
