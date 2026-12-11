import pino from 'pino';
import { config } from './config.js';

// Logs carry ids and outcomes only. Request bodies, query strings and any
// field that could hold patient data are never logged; the redact list is a
// second line of defence in case one slips into a log call.
export const REDACT_PATHS = [
    'req.headers.cookie',
    'req.headers.authorization',
    'body',
    'formData',
    '*.formData',
    'patientName',
    '*.patientName',
    'password',
    '*.password',
    'email',
    '*.email',
    // Two-factor secrets and codes.
    ...['secret', 'backupCodes', 'totpURI'].flatMap((k) => [k, `*.${k}`]),
    // Patient and result data (Phase 2).
    ...['patient', 'familyName', 'givenName', 'dob', 'phone', 'mrn', 'clinician', 'notes', 'values', 'value', 'comment', 'reason', 'correctionReason', 'reviewNotes', 'raw', 'zpl'].flatMap((k) => [k, `*.${k}`]),
];

export function createLogger({ level = config.isTest ? 'silent' : config.logLevel, destination } = {}) {
    return pino({ level, redact: { paths: REDACT_PATHS, censor: '[redacted]' } }, destination);
}

export const logger = createLogger();

// Log one line per request: method, path without query string, status, time, user id.
export function requestLogger(log = logger) {
    return (req, res, next) => {
        const start = process.hrtime.bigint();
        res.on('finish', () => {
            log.info(
                {
                    method: req.method,
                    path: req.originalUrl.split('?')[0],
                    status: res.statusCode,
                    ms: Number(process.hrtime.bigint() - start) / 1e6,
                    userId: req.user?.id,
                },
                'request',
            );
        });
        next();
    };
}
