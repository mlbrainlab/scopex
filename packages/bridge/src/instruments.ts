import { z } from 'zod';
import { instrumentConfig, type InstrumentConfig, type InstrumentState } from '@scopex/shared/bridge/contract';
import { tcpClient, tcpServer, type Link, type State } from './transports/tcp.ts';
import { serialLink, type SerialPortClass } from './transports/serial.ts';
import type { ByteStream } from './astm/link.ts';
import { hl7Session } from './drivers/hl7.ts';
import { astmSession } from './drivers/astm.ts';
import { queryAnswer, type CodesFor, type QueryAnswer } from './astm/hostQuery.ts';
import type { Queue } from './queue.ts';
import type { Log } from './log.ts';

// Runs one link per active instrument, and starts, stops or restarts links
// as the configuration from Scopex changes. An instrument this bridge
// doesn't understand (set up for a newer bridge) is reported as unsupported;
// the others keep running.

interface Running {
    key: string;
    link: Link;
    state: InstrumentState;
    // The latest configuration, such as the analyzer's codes for host queries.
    config: InstrumentConfig;
}

// The open orders for specimen IDs, and the instrument's codes for each test.
export type HostQuery = (instrument: InstrumentConfig, ids: string[]) => Promise<{ answers: QueryAnswer[]; codesFor: CodesFor }>;

export interface InstrumentsOptions {
    hostQuery?: HostQuery;
    // Tests use a mock serial port.
    serialPort?: SerialPortClass;
}

const idOnly = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/), active: z.boolean().optional() });

export class Instruments {
    private readonly running = new Map<string, Running>();
    private unsupported: InstrumentState[] = [];
    private readonly queue: Queue;
    private readonly log: Log;
    private readonly onQueued: () => void;
    private readonly options: InstrumentsOptions;

    constructor(queue: Queue, log: Log, onQueued: () => void, options: InstrumentsOptions = {}) {
        this.queue = queue;
        this.log = log;
        this.onQueued = onQueued;
        this.options = options;
    }

    async apply(entries: unknown[]) {
        const wanted = new Map<string, InstrumentConfig>();
        const unsupported: InstrumentState[] = [];
        for (const entry of entries) {
            const parsed = instrumentConfig.safeParse(entry);
            if (parsed.success) {
                if (parsed.data.active) wanted.set(parsed.data.id, parsed.data);
                continue;
            }
            const known = idOnly.safeParse(entry);
            if (known.success && known.data.active !== false) {
                unsupported.push({ id: known.data.id, state: 'unsupported', detail: 'this bridge needs updating for this instrument', since: new Date().toISOString() });
                this.log.warn({ instrument: known.data.id }, 'instrument not supported by this bridge version');
            }
        }
        this.unsupported = unsupported;
        for (const [id, run] of this.running) {
            const next = wanted.get(id);
            if (!next || keyOf(next) !== run.key) {
                await run.link.close();
                this.running.delete(id);
                this.log.info({ instrument: id }, 'instrument stopped');
            }
        }
        for (const [id, config] of wanted) {
            const run = this.running.get(id);
            if (run) run.config = config;
            else this.start(config);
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
        const base = { instrumentId: config.id, queue: this.queue, log: this.log, onQueued: this.onQueued };
        const hostQuery = this.options.hostQuery;
        const onStream = (stream: ByteStream & { on(event: 'close', l: () => void): unknown }) => {
            const current = () => this.running.get(config.id)?.config ?? config;
            const lookup = config.hostQuery && hostQuery ? (ids: string[]) => hostQuery(current(), ids) : undefined;
            if (config.driver === 'hl7') {
                hl7Session(stream, { ...base, ...(lookup ? { hostQuery: lookup } : {}) });
                return;
            }
            const link = astmSession(stream, {
                ...base,
                ...(lookup ? { hostQuery: (ids: string[]) => lookup(ids).then(({ answers, codesFor }) => queryAnswer(answers, codesFor)) } : {}),
            });
            stream.on('close', () => link.close());
        };
        const t = config.transport;
        const link =
            t.kind === 'tcp-server'
                ? tcpServer({ host: t.host, port: t.port }, onStream, onState)
                : t.kind === 'tcp-client'
                  ? tcpClient({ host: t.host, port: t.port }, onStream, onState)
                  : serialLink(t, onStream, onState, this.options.serialPort);
        this.running.set(config.id, { key: keyOf(config), link, state, config });
        this.log.info({ instrument: config.id, driver: config.driver, transport: t.kind, ...(t.kind === 'serial' ? { path: t.path } : { port: t.port }) }, 'instrument started');
    }

    states(): InstrumentState[] {
        return [...[...this.running.values()].map((r) => ({ ...r.state })), ...this.unsupported];
    }

    async stop() {
        await Promise.all([...this.running.values()].map((r) => r.link.close()));
        this.running.clear();
    }
}

// What a link depends on: a change restarts it. Other settings, such as the
// analyzer's codes, apply without a restart.
const keyOf = (i: InstrumentConfig) => JSON.stringify([i.driver, i.transport, i.hostQuery]);
