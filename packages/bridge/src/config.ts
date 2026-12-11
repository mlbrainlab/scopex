import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { createPrivateKey, type KeyObject } from 'node:crypto';

// Where the bridge keeps its identity (bridge.json) and its queue
// (queue.db): SCOPEX_BRIDGE_DIR, or ./bridge-data. Both hold secrets or
// patient data, so the folder and files are readable by this user only.

export const dataDir = (dir = process.env.SCOPEX_BRIDGE_DIR) => path.resolve(dir ?? 'bridge-data');

export interface Identity {
    // The Scopex address, such as https://lab.example.org.
    url: string;
    bridgeId: string;
    name: string;
    // Ed25519, PKCS#8 PEM. The API has only the public half.
    privateKey: string;
}

const file = (dir: string) => path.join(dir, 'bridge.json');

export function ensureDir(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export function loadIdentity(dir: string): Identity | null {
    if (!existsSync(file(dir))) return null;
    const data = JSON.parse(readFileSync(file(dir), 'utf8')) as Partial<Identity>;
    if (!data.url || !data.bridgeId || !data.privateKey) throw new Error(`${file(dir)} is incomplete. Pair the bridge again.`);
    return { url: data.url, bridgeId: data.bridgeId, name: data.name ?? '', privateKey: data.privateKey };
}

export function saveIdentity(dir: string, identity: Identity) {
    ensureDir(dir);
    writeFileSync(file(dir), JSON.stringify(identity, null, 2) + '\n', { mode: 0o600 });
    // Also when the file already existed with wider permissions.
    chmodSync(file(dir), 0o600);
}

export const privateKeyOf = (identity: Identity): KeyObject => createPrivateKey(identity.privateKey);

const number = (value: string | undefined, fallback: number, min: number) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= min ? n : fallback;
};

export interface Settings {
    pollSeconds: number;
    retentionDays: number;
    // Where results for EMRs are written as files; empty: <data folder>/export.
    exportDir: string;
}

// POLL_SECONDS: how often the bridge checks in (heartbeat, configuration).
// RETENTION_DAYS: how long delivered messages keep their text on this computer.
// SCOPEX_EXPORT_DIR: the folder EMR interfaces that take files write under.
export function settings(env = process.env): Settings {
    return {
        pollSeconds: number(env.POLL_SECONDS, 10, 2),
        retentionDays: number(env.RETENTION_DAYS, 7, 1),
        exportDir: env.SCOPEX_EXPORT_DIR?.trim() ?? '',
    };
}

// Messages hold patient details, so they travel over HTTPS. Plain HTTP is
// accepted for this computer only, unless allowed: with --allow-http, or
// SCOPEX_ALLOW_HTTP=true, which the Compose file sets for the bridge
// service, whose traffic to the app stays inside Docker.
export function addressProblem(url: string, allowHttp = false): string | null {
    let u: URL;
    try {
        u = new URL(url);
    } catch {
        return `Not a web address: ${url}`;
    }
    if (u.protocol === 'https:') return null;
    if (u.protocol !== 'http:') return `Use an https:// address, not ${u.protocol}`;
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const loopback = host === 'localhost' || host === '::1' || /^127\./.test(host);
    if (loopback || allowHttp) return null;
    return `Use an https:// address: messages carry patient details. (On a trusted network, --allow-http pairs over plain HTTP.)`;
}
