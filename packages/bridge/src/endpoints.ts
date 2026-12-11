import { endpointConfig, type EndpointConfig, type InstrumentState } from '@scopex/shared/bridge/contract';
import { tcpServer, type Link, type State } from './transports/tcp.ts';
import { hl7Session } from './drivers/hl7.ts';
import type { Queue } from './queue.ts';
import type { Log } from './log.ts';

// EMR interfaces: for each, the bridge listens for the EMR's orders (HL7
// over MLLP). Each message is queued before the EMR gets its AA, as with
// analyzers. A connection from an address not on the interface's list is
// closed at once: anyone who can reach the port could otherwise create
// patients and orders.

interface Running {
    key: string;
    link: Link;
    state: InstrumentState;
}

// An IPv4 address as Node may report it on a dual-stack socket.
export const plainAddress = (address: string | undefined) => (address ?? '').replace(/^::ffff:/i, '');

export function allowed(address: string | undefined, allowFrom: string[]) {
    if (!allowFrom.length) return true;
    const a = plainAddress(address).toLowerCase();
    return allowFrom.some((x) => plainAddress(x.trim()).toLowerCase() === a);
}

export class Endpoints {
    private readonly running = new Map<string, Running>();
    private readonly queue: Queue;
    private readonly log: Log;
    private readonly onQueued: () => void;

    constructor(queue: Queue, log: Log, onQueued: () => void) {
        this.queue = queue;
        this.log = log;
        this.onQueued = onQueued;
    }

    async apply(entries: unknown[]) {
        const wanted = new Map<string, EndpointConfig & { ordersIn: NonNullable<EndpointConfig['ordersIn']> }>();
        for (const entry of entries) {
            const parsed = endpointConfig.safeParse(entry);
            if (parsed.success && parsed.data.active && parsed.data.ordersIn) wanted.set(parsed.data.id, { ...parsed.data, ordersIn: parsed.data.ordersIn });
        }
        for (const [id, run] of this.running) {
            const next = wanted.get(id);
            if (!next || keyOf(next) !== run.key) {
                await run.link.close();
                this.running.delete(id);
                this.log.info({ endpoint: id }, 'EMR interface stopped');
            }
        }
        for (const [id, config] of wanted) if (!this.running.has(id)) this.start(config);
    }

    private start(config: EndpointConfig & { ordersIn: NonNullable<EndpointConfig['ordersIn']> }) {
        const state: InstrumentState = { id: config.id, state: 'connecting', detail: '', since: new Date().toISOString() };
        const onState = (s: State) => {
            if (s.state !== state.state || s.detail !== state.detail) {
                Object.assign(state, s, { since: new Date().toISOString() });
                this.log.info({ endpoint: config.id, state: s.state, detail: s.detail }, 'EMR interface connection');
            }
        };
        const { host, port, allowFrom } = config.ordersIn;
        const link = tcpServer(
            { host, port },
            (socket) => {
                if (!allowed(socket.remoteAddress, allowFrom)) {
                    this.log.warn({ endpoint: config.id, from: plainAddress(socket.remoteAddress) }, 'closed a connection from an address not allowed for this EMR interface');
                    socket.destroy();
                    return;
                }
                hl7Session(socket, { instrumentId: config.id, channel: 'emr', queue: this.queue, log: this.log, onQueued: this.onQueued });
            },
            onState,
        );
        this.running.set(config.id, { key: keyOf(config), link, state });
        this.log.info({ endpoint: config.id, port }, 'EMR interface started');
    }

    states(): InstrumentState[] {
        return [...this.running.values()].map((r) => ({ ...r.state }));
    }

    async stop() {
        await Promise.all([...this.running.values()].map((r) => r.link.close()));
        this.running.clear();
    }
}

const keyOf = (e: EndpointConfig) => JSON.stringify(e.ordersIn);
