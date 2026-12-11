import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { bridgeConfig, MAX_PUSH, MAX_PUSH_BYTES, type BridgeConfig, type PushedMessage } from '@scopex/shared/bridge/contract';
import { ApiClient, ApiError } from './client.ts';
import { Instruments } from './instruments.ts';
import { Queue } from './queue.ts';
import { privateKeyOf, type Identity, type Settings } from './config.ts';
import type { Log } from './log.ts';
import { VERSION } from './version.ts';

// The running bridge: the instruments' links, an uploader that sends queued
// messages to Scopex, and a poller that checks in and picks up changes to
// the configuration. Without internet the links keep running from the last
// configuration and messages wait in the queue.

const MAX_BACKOFF_MS = 5 * 60_000;
const IDLE_MS = 5_000;
const PURGE_EVERY_MS = 6 * 60 * 60_000;

export interface ServiceOptions {
    identity: Identity;
    dir: string;
    settings: Settings;
    log: Log;
}

export class BridgeService {
    readonly queue: Queue;
    readonly instruments: Instruments;
    private readonly client: ApiClient;
    private readonly log: Log;
    private readonly settings: Settings;
    private configVersion = '';
    private running = false;
    private wake: (() => void) | null = null;
    private loops: Promise<void>[] = [];
    private stopSignal = new AbortController();

    constructor({ identity, dir, settings, log }: ServiceOptions) {
        this.log = log;
        this.settings = settings;
        this.queue = new Queue(path.join(dir, 'queue.db'));
        this.client = new ApiClient(identity.url, identity.bridgeId, privateKeyOf(identity));
        this.instruments = new Instruments(this.queue, log, () => this.wake?.());
    }

    async start() {
        this.running = true;
        // The last configuration Scopex sent, so instruments run before the
        // first poll, and through an outage.
        const cached = this.queue.get('config');
        if (cached) {
            const config = bridgeConfig.safeParse(JSON.parse(cached));
            if (config.success) await this.useConfig(config.data);
        }
        this.loops = [this.pollLoop(), this.uploadLoop(), this.purgeLoop()];
        this.log.info({ version: VERSION, host: os.hostname() }, 'bridge started');
    }

    async stop() {
        this.running = false;
        this.stopSignal.abort();
        this.wake?.();
        await Promise.allSettled(this.loops);
        await this.instruments.stop();
        this.queue.close();
        this.log.info('bridge stopped');
    }

    private async useConfig(config: BridgeConfig) {
        this.configVersion = config.version;
        await this.instruments.apply(config.instruments);
    }

    private heartbeat() {
        return this.client.poll({ version: VERSION, queue: this.queue.stats(), instruments: this.instruments.states() });
    }

    // One check-in: send the heartbeat, fetch the configuration if it changed.
    // After a change, the new connections are reported a second later rather
    // than at the next check-in, so the Instruments page shows them at once.
    async pollOnce() {
        const res = await this.heartbeat();
        if (res.configVersion !== this.configVersion) {
            const config = await this.client.config();
            this.queue.set('config', JSON.stringify(config));
            await this.useConfig(config);
            this.log.info({ instruments: config.instruments.length }, 'configuration updated');
            await sleep(1000, undefined, { signal: this.stopSignal.signal }).catch(() => {});
            if (this.running) await this.heartbeat();
        }
    }

    // One upload: the oldest queued messages. Returns how many were sent.
    async uploadOnce(): Promise<number> {
        const rows = this.queue.pending(MAX_PUSH, MAX_PUSH_BYTES - 100_000);
        if (!rows.length) return 0;
        const messages: PushedMessage[] = rows.map((r) => ({ queueId: r.id, instrument: r.instrument, protocol: r.protocol as PushedMessage['protocol'], receivedAt: r.receivedAt, raw: r.raw }));
        try {
            const outcomes = await this.client.push(messages);
            const byId = new Map(outcomes.map((o) => [o.queueId, o]));
            const later: string[] = [];
            for (const row of rows) {
                const outcome = byId.get(row.id);
                if (!outcome || outcome.status === 'received') later.push(row.id);
                else this.queue.delivered(row.id, outcome.status);
            }
            if (later.length) this.queue.attempted(later, 'not yet processed by Scopex');
            const tally = outcomes.reduce<Record<string, number>>((t, o) => ({ ...t, [o.status]: (t[o.status] ?? 0) + 1 }), {});
            this.log.info(tally, 'messages delivered');
            return rows.length - later.length;
        } catch (err) {
            this.queue.attempted(
                rows.map((r) => r.id),
                errorText(err),
            );
            throw err;
        }
    }

    private async pause(ms: number) {
        await new Promise<void>((resolve) => {
            const timer = setTimeout(done, ms);
            this.wake = done;
            function done() {
                clearTimeout(timer);
                resolve();
            }
        });
        this.wake = null;
    }

    private async uploadLoop() {
        let backoff = 1000;
        while (this.running) {
            try {
                const sent = await this.uploadOnce();
                backoff = 1000;
                // More waiting: send on. Otherwise wait for a new message,
                // or a while for Scopex to finish ones it is still on.
                if (sent && this.queue.stats().pending) continue;
                await this.pause(IDLE_MS);
            } catch (err) {
                this.log.warn({ err: errorText(err), retryInMs: backoff }, 'could not deliver messages; will try again');
                await this.pause(backoff);
                backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
            }
        }
    }

    private async pollLoop() {
        let backoff = this.settings.pollSeconds * 1000;
        while (this.running) {
            try {
                await this.pollOnce();
                backoff = this.settings.pollSeconds * 1000;
            } catch (err) {
                this.log.warn({ err: errorText(err) }, 'could not reach Scopex');
                backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
            }
            await sleep(backoff, undefined, { signal: this.stopSignal.signal }).catch(() => {});
        }
    }

    private async purgeLoop() {
        while (this.running) {
            try {
                const { cleared, removed } = this.queue.purge(this.settings.retentionDays);
                if (cleared || removed) this.log.info({ cleared, removed }, 'old delivered messages cleared');
            } catch (err) {
                this.log.warn({ err: errorText(err) }, 'could not clear old messages');
            }
            await sleep(PURGE_EVERY_MS, undefined, { signal: this.stopSignal.signal }).catch(() => {});
        }
    }
}

function errorText(err: unknown): string {
    if (err instanceof ApiError) return `${err.status} ${err.code}`;
    const e = err as { name?: string; cause?: { code?: string }; message?: string };
    return e.cause?.code ?? (e.name === 'TimeoutError' ? 'timeout' : (e.message ?? String(err))).slice(0, 200);
}
