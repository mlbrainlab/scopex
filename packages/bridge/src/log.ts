import pino from 'pino';

// The bridge logs what it did (connections, counts, errors), never message
// content: analyzer messages hold patient names and results. The redact
// list is a second line of defence.
export const REDACT = ['raw', '*.raw', 'zpl', '*.zpl', 'jobs', '*.jobs', 'body', '*.body', 'privateKey', '*.privateKey', 'values', '*.values'];

export type Log = pino.Logger;

export function createLog(level = process.env.LOG_LEVEL ?? 'info'): Log {
    return pino({ level, base: { service: 'scopex-bridge' }, redact: { paths: REDACT, censor: '[redacted]' } });
}
