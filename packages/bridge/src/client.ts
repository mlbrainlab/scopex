import type { KeyObject } from 'node:crypto';
import {
    bridgeConfig,
    jobAckResponse,
    type JobAck,
    type DeliveryAck,
    pairResponse,
    ordersResponse,
    pollResponse,
    pushResponse,
    queryResponse,
    type BridgeConfig,
    type CachedOrder,
    type OrdersResponse,
    type QueryRequest,
    type PairRequest,
    type PairResponse,
    type PollRequest,
    type PollResponse,
    type PushedMessage,
    type PushOutcome,
} from '@scopex/shared/bridge/contract';
import { signRequest } from '@scopex/shared/bridge/sign';
import type { z } from 'zod';

// Calls to the Scopex API, each signed with the bridge's key. Only outbound
// HTTPS: nothing on the internet can reach the bridge.

export class ApiError extends Error {
    readonly status: number;
    readonly code: string;
    constructor(status: number, code: string, message: string) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

const TIMEOUT_MS = 20_000;

async function read<T extends z.ZodType>(res: Response, schema: T): Promise<z.infer<T>> {
    const text = await res.text();
    let body: { error?: string; code?: string } = {};
    try {
        body = text ? JSON.parse(text) : {};
    } catch {
        // not JSON: a proxy's error page, say
    }
    if (!res.ok) throw new ApiError(res.status, body.code ?? `http_${res.status}`, body.error ?? `Scopex answered ${res.status}`);
    return schema.parse(body);
}

export class ApiClient {
    private readonly base: URL;
    private readonly key: KeyObject;
    private readonly bridgeId: string;

    constructor(url: string, bridgeId: string, key: KeyObject) {
        this.base = new URL(url);
        this.bridgeId = bridgeId;
        this.key = key;
    }

    private async call<T extends z.ZodType>(method: 'GET' | 'POST', path: string, schema: T, body?: unknown, timeoutMs = TIMEOUT_MS): Promise<z.infer<T>> {
        const url = new URL(path, this.base);
        const text = body === undefined ? '' : JSON.stringify(body);
        const headers: Record<string, string> = signRequest(this.key, this.bridgeId, method, url.pathname + url.search, text);
        if (text) headers['content-type'] = 'application/json';
        const res = await fetch(url, { method, headers, ...(text ? { body: text } : {}), signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
        return read(res, schema);
    }

    poll(body: PollRequest): Promise<PollResponse> {
        return this.call('POST', '/api/v1/bridge/poll', pollResponse, body);
    }

    config(): Promise<BridgeConfig> {
        return this.call('GET', '/api/v1/bridge/config', bridgeConfig);
    }

    // The open orders this bridge's host-query analyzers may ask about.
    orders(): Promise<OrdersResponse> {
        return this.call('GET', '/api/v1/bridge/orders', ordersResponse);
    }

    // A live host query; quick, since the analyzer is waiting.
    async query(body: QueryRequest, timeoutMs = 5_000): Promise<CachedOrder[]> {
        return (await this.call('POST', '/api/v1/bridge/query', queryResponse, body, timeoutMs)).orders;
    }

    // Whether a job was done; returns the job's status in Scopex.
    async ack(id: string, body: JobAck): Promise<string> {
        return (await this.call('POST', `/api/v1/bridge/jobs/${encodeURIComponent(id)}/ack`, jobAckResponse, body)).status;
    }

    async ackDelivery(id: string, body: DeliveryAck): Promise<string> {
        return (await this.call('POST', `/api/v1/bridge/deliveries/${encodeURIComponent(id)}/ack`, jobAckResponse, body)).status;
    }

    async push(messages: PushedMessage[]): Promise<PushOutcome[]> {
        return (await this.call('POST', '/api/v1/bridge/messages', pushResponse, { messages })).outcomes;
    }

    // The one unsigned call: trading the code an admin gave for this
    // bridge's place in Scopex.
    static async pair(url: string, body: PairRequest): Promise<PairResponse> {
        const res = await fetch(new URL('/api/v1/bridge/pair', url), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(TIMEOUT_MS),
            redirect: 'error',
        });
        return read(res, pairResponse);
    }
}
