import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { BRIDGE_FEATURES, SSH_PUBLIC_KEY, bridgeConfig, delivery as deliverySchema, MAX_PUSH, MAX_PUSH_BYTES, printJob, type BridgeConfig, type Delivery, type CachedOrder, type InstrumentConfig, type PollResponse, type PrintJob, type PushedMessage } from '@scopex/shared/bridge/contract';
import { printError, sendRaw } from './transports/printer.ts';
import { sendMllp, writeExport, type SendOutcome } from './transports/emr.ts';
import { loadSshKey, sendSftp, type SshKey } from './transports/sftp.ts';
import type { SerialPortClass } from './transports/serial.ts';
import { ApiClient, ApiError } from './client.ts';
import { Instruments } from './instruments.ts';
import { Endpoints } from './endpoints.ts';
import { orderKey, Queue, type JobResult } from './queue.ts';
import { privateKeyOf, type Identity, type Settings } from './config.ts';
import type { Log } from './log.ts';
import { VERSION } from './version.ts';

// The running bridge: the instruments' links, an uploader that sends queued
// messages to Scopex, and a poller that checks in and picks up changes to
// the configuration and print jobs. Without internet the links keep running
// from the last configuration and messages wait in the queue.

const MAX_BACKOFF_MS = 5 * 60_000;
const IDLE_MS = 5_000;
const PURGE_EVERY_MS = 6 * 60 * 60_000;
// After an EMR couldn't be reached, the rest of a backlog for it waits this long.
const DOWN_MS = 30_000;

// A delivery's recorded result, to report again.
const storedOutcome = (r: JobResult): SendOutcome =>
    r.outcome === 'unreachable'
        ? { outcome: 'failed', ackCode: r.code, text: r.error, unreachable: true }
        : { outcome: (['accepted', 'rejected'].includes(r.outcome) ? r.outcome : 'failed') as SendOutcome['outcome'], ackCode: r.code, text: r.error };

export interface ServiceOptions {
    identity: Identity;
    dir: string;
    settings: Settings;
    log: Log;
    serialPort?: SerialPortClass;
    // The order cache is fetched at most this often (a busy lab changes
    // orders all the time).
    ordersEveryMs?: number;
}

export class BridgeService {
    readonly queue: Queue;
    readonly instruments: Instruments;
    readonly endpoints: Endpoints;
    private readonly client: ApiClient;
    private readonly log: Log;
    private readonly settings: Settings;
    private configVersion = '';
    private ordersStamp = '';
    private ordersFetchedAt = 0;
    private readonly ordersEveryMs: number;
    private running = false;
    private wake: (() => void) | null = null;
    private loops: Promise<void>[] = [];
    private stopSignal = new AbortController();
    // Print jobs run one at a time, apart from the poll, so a slow printer
    // doesn't hold up the heartbeat.
    private printing: Promise<void> = Promise.resolve();
    private readonly printQueued = new Set<string>();
    // Results for EMRs, one at a time too, apart from printing: a label
    // never waits behind an EMR that is slow to answer.
    private sending: Promise<void> = Promise.resolve();
    private readonly sendQueued = new Set<string>();
    private readonly exportDir: string;
    private readonly dir: string;
    // For SFTP servers: loaded (or made) at start.
    private sshKey: SshKey | null = null;
    // EMRs (host:port) that couldn't be reached, until when.
    private readonly downUntil = new Map<string, number>();
    // Changeable for tests.
    ackTimeoutMs = 30_000;

    constructor({ identity, dir, settings, log, serialPort, ordersEveryMs = 60_000 }: ServiceOptions) {
        this.ordersEveryMs = ordersEveryMs;
        this.log = log;
        this.settings = settings;
        this.exportDir = settings.exportDir || path.join(dir, 'export');
        this.dir = dir;
        this.queue = new Queue(path.join(dir, 'queue.db'));
        this.client = new ApiClient(identity.url, identity.bridgeId, privateKeyOf(identity));
        this.instruments = new Instruments(this.queue, log, () => this.wake?.(), { hostQuery: (i, ids) => this.answerQuery(i, ids), ...(serialPort ? { serialPort } : {}) });
        this.endpoints = new Endpoints(this.queue, log, () => this.wake?.());
    }

    async start() {
        this.running = true;
        try {
            this.sshKey = await loadSshKey(this.dir);
            // Scopex takes only an Ed25519 key: one put here by hand that
            // isn't still works for SFTP, but isn't shown in Scopex.
            if (!SSH_PUBLIC_KEY.test(this.sshKey.publicKey)) this.log.warn('the SSH key isn’t Ed25519; Scopex won’t show it (scopex-bridge ssh-key prints it)');
        } catch (err) {
            this.log.error({ err: errorText(err) }, 'could not load the SSH key; results can’t go to SFTP servers');
        }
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
        await this.printing;
        await this.sending;
        await this.instruments.stop();
        await this.endpoints.stop();
        this.queue.close();
        this.log.info('bridge stopped');
    }

    private async useConfig(config: BridgeConfig) {
        this.configVersion = config.version;
        await this.instruments.apply(config.instruments);
        await this.endpoints.apply(config.endpoints);
    }

    // Every heartbeat's answer may hold jobs.
    private async heartbeat(): Promise<PollResponse> {
        const res = await this.client.poll({ version: VERSION, features: [...BRIDGE_FEATURES], queue: this.queue.stats(), instruments: [...this.instruments.states(), ...this.endpoints.states()], ...(this.sshKey && SSH_PUBLIC_KEY.test(this.sshKey.publicKey) ? { sshKey: this.sshKey.publicKey } : {}) });
        this.takeJobs(res.jobs);
        this.takeDeliveries(res.deliveries);
        return res;
    }

    // One check-in: send the heartbeat, fetch the configuration if it changed.
    // After a change, the new connections are reported a second later rather
    // than at the next check-in, so the Instruments page shows them at once.
    async pollOnce() {
        const res = await this.heartbeat();
        await this.resendAcks();
        if (res.configVersion !== this.configVersion) {
            const config = await this.client.config();
            this.queue.set('config', JSON.stringify(config));
            await this.useConfig(config);
            this.log.info({ instruments: config.instruments.length }, 'configuration updated');
            await sleep(1000, undefined, { signal: this.stopSignal.signal }).catch(() => {});
            if (this.running) await this.heartbeat();
        }
        if (res.ordersStamp && res.ordersStamp !== this.ordersStamp) {
            if (Date.now() - this.ordersFetchedAt >= this.ordersEveryMs) await this.refreshOrders();
        }
        else if (!res.ordersStamp && this.ordersStamp !== 'none') {
            // No host-query instrument any more: keep no patient details.
            this.queue.replaceOrders([]);
            this.ordersStamp = 'none';
        }
    }

    // The open orders host-query analyzers may ask about, kept for when
    // Scopex can't be reached. Fetched only when they changed.
    async refreshOrders() {
        this.ordersFetchedAt = Date.now();
        const { stamp, orders } = await this.client.orders();
        this.queue.replaceOrders(orders);
        this.ordersStamp = stamp;
        this.log.info({ orders: orders.length }, 'order cache updated');
    }

    // An analyzer asks which tests to run: Scopex is asked first; without an
    // answer within 5 seconds, the cached orders answer. Nothing about the
    // patients is logged.
    async answerQuery(instrument: InstrumentConfig, ids: string[]) {
        let found: (CachedOrder | null)[];
        let source = 'scopex';
        try {
            const orders = await this.client.query({ instrument: instrument.id, ids });
            found = ids.map((id) => orders.find((o) => o.ids.some((x) => orderKey(x) === orderKey(id))) ?? null);
        } catch {
            source = 'cache';
            found = ids.map((id) => this.queue.findOrder(id));
        }
        this.log.info({ instrument: instrument.id, asked: ids.length, found: found.filter(Boolean).length, source }, 'host query answered');
        const codesFor = (panel: string) => instrument.orderCodes[panel] ?? [panel];
        return { answers: ids.map((id, i) => ({ id, order: found[i] ?? null })), codesFor };
    }

    // ---------- Print jobs ----------

    private takeJobs(entries: unknown[]) {
        for (const entry of entries) {
            const parsed = printJob.safeParse(entry);
            if (!parsed.success) {
                this.log.warn('a job this bridge doesn’t understand was skipped');
                continue;
            }
            const job = parsed.data;
            if (this.printQueued.has(job.id)) continue;
            const before = this.queue.jobResult(job.id);
            // Printed already, or failed and Scopex hasn't heard: say so again.
            // Failed and Scopex has heard: this is the next attempt.
            if (before && (before.ok || !before.acked)) {
                void this.sendAck(job.id, before.ok, before.error);
                continue;
            }
            this.printQueued.add(job.id);
            this.printing = this.printing
                .then(() => this.print(job))
                .catch((err) => this.log.warn({ job: job.id, err: errorText(err) }, 'print job stopped'))
                .finally(() => this.printQueued.delete(job.id));
        }
    }

    private async print(job: PrintJob) {
        if (!this.running) return;
        let ok = true;
        let error = '';
        try {
            await sendRaw(job.printer.host, job.printer.port, job.zpl, { signal: this.stopSignal.signal });
        } catch (err) {
            ok = false;
            error = printError(err);
            // Stopped part way: Scopex hands the job out again later.
            if (!this.running) return;
        }
        this.queue.jobFinished(job.id, ok, error);
        this.log.info({ job: job.id, labels: job.labels, ok, ...(error ? { err: error } : {}) }, ok ? 'labels printed' : 'labels not printed');
        await this.sendAck(job.id, ok, error);
    }

    private async sendAck(id: string, ok: boolean, error: string) {
        const before = this.queue.jobResult(id);
        if (before?.kind === 'delivery') return this.sendDeliveryAck(id, storedOutcome(before));
        try {
            await this.client.ack(id, { ok, error });
            this.queue.jobAcked(id);
        } catch (err) {
            // Scopex no longer has the job: nothing to tell it.
            if (err instanceof ApiError && err.status === 404) this.queue.jobAcked(id);
            else this.log.warn({ job: id, err: errorText(err) }, 'could not report a print job; will try again');
        }
    }

    // Answers that didn't reach Scopex, sent again at each poll.
    private async resendAcks() {
        for (const r of this.queue.unackedJobs()) if (!this.printQueued.has(r.id) && !this.sendQueued.has(r.id)) await this.sendAck(r.id, r.ok, r.error);
    }

    // ---------- Results for EMRs ----------

    // Each message is recorded under its delivery and control ID: one sent
    // again (a new control ID) is a new message to send.
    private takeDeliveries(entries: unknown[]) {
        for (const entry of entries) {
            const parsed = deliverySchema.safeParse(entry);
            if (!parsed.success) {
                this.log.warn('a delivery this bridge doesn’t understand was skipped');
                continue;
            }
            const d = parsed.data;
            const key = `${d.id}:${d.controlId}`;
            if (this.sendQueued.has(key)) continue;
            const before = this.queue.jobResult(key);
            // Answered already (or failed and Scopex hasn't heard): say so
            // again. A failure Scopex has heard of: this is the next attempt.
            if (before && (before.ok || !before.acked)) {
                void this.sendDeliveryAck(key, storedOutcome(before));
                continue;
            }
            this.sendQueued.add(key);
            this.sending = this.sending
                .then(() => this.deliver(d, key))
                .catch((err) => this.log.warn({ delivery: d.id, err: errorText(err) }, 'delivery stopped'))
                .finally(() => this.sendQueued.delete(key));
        }
    }

    private async deliver(d: Delivery, key: string) {
        if (!this.running) return;
        const t = d.target;
        const target = t.kind === 'mllp' ? `${t.host}:${t.port}` : t.kind === 'sftp' ? `sftp:${t.host}:${t.port}` : `file:${t.folder}`;
        // An EMR that couldn't be reached a moment ago isn't tried again for
        // each message in a backlog.
        const down = (this.downUntil.get(target) ?? 0) > Date.now();
        const result: SendOutcome = down
            ? { outcome: 'failed', ackCode: '', text: 'not tried: the EMR couldn’t be reached a moment ago', unreachable: true }
            : t.kind === 'mllp'
              ? await sendMllp(t.host, t.port, d.hl7, d.controlId, { ackTimeoutMs: this.ackTimeoutMs, signal: this.stopSignal.signal })
              : t.kind === 'sftp'
                ? await sendSftp(t, d.controlId, d.hl7, { key: this.sshKey, timeoutMs: this.ackTimeoutMs, signal: this.stopSignal.signal })
                : await writeExport(this.exportDir, t.folder, d.controlId, d.hl7);
        // Stopped part way: Scopex hands it out again later.
        if (!this.running && result.outcome === 'failed') return;
        if (result.unreachable && !down) this.downUntil.set(target, Date.now() + DOWN_MS);
        if (!result.unreachable) this.downUntil.delete(target);
        // Finished for good once the EMR answered either way; a failure is
        // tried again when Scopex hands it out again.
        this.queue.jobFinished(key, result.outcome !== 'failed', result.text, new Date(), {
            kind: 'delivery',
            outcome: result.unreachable ? 'unreachable' : result.outcome,
            code: result.ackCode,
        });
        // The EMR's reason for refusing may name the patient: only its code is logged.
        this.log.info(
            { delivery: d.id, to: d.target.kind, outcome: result.outcome, ...(result.ackCode ? { ack: result.ackCode } : {}), ...(result.outcome === 'failed' ? { err: result.text } : {}) },
            result.outcome === 'accepted' ? 'results delivered' : 'results not delivered',
        );
        await this.sendDeliveryAck(key, result);
    }

    private async sendDeliveryAck(key: string, result: SendOutcome) {
        const [id = '', controlId = ''] = key.split(':');
        try {
            await this.client.ackDelivery(id, { controlId, outcome: result.outcome, ackCode: result.ackCode, text: result.text, unreachable: Boolean(result.unreachable) });
            this.queue.jobAcked(key);
        } catch (err) {
            if (err instanceof ApiError && err.status === 404) this.queue.jobAcked(key);
            else this.log.warn({ delivery: id, err: errorText(err) }, 'could not report a delivery; will try again');
        }
    }

    // Waits for the deliveries taken so far (for tests).
    async delivered() {
        await this.sending;
    }

    // Waits for the print jobs taken so far (for tests).
    async printed() {
        await this.printing;
    }

    // One upload: the oldest queued messages. Returns how many were sent.
    async uploadOnce(): Promise<number> {
        const rows = this.queue.pending(MAX_PUSH, MAX_PUSH_BYTES - 100_000);
        if (!rows.length) return 0;
        const messages: PushedMessage[] = rows.map((r) => ({ queueId: r.id, channel: r.channel, instrument: r.instrument, protocol: r.protocol as PushedMessage['protocol'], receivedAt: r.receivedAt, raw: r.raw }));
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
