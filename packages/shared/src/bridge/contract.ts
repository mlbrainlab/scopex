import { z } from 'zod';

// What the lab bridge and the API say to each other. The bridge only makes
// outbound HTTPS requests to /api/v1/bridge/*, each one signed with its own
// key (see sign.ts); the API never opens a connection to the lab.

export const PROTOCOLS = ['hl7'] as const;
export type Protocol = (typeof PROTOCOLS)[number];

// What happened to one message the bridge delivered.
//   matched: every result went to its order; partial: some did;
//   unmatched: none did (they wait on the Unmatched results page);
//   qc: a quality-control sample, kept but never matched to a patient;
//   duplicate: the analyzer sent the same message again;
//   error: the message couldn't be read, or differs from one already
//   received under the same control ID.
export const MESSAGE_OUTCOMES = ['matched', 'partial', 'unmatched', 'qc', 'duplicate', 'error'] as const;
export type MessageOutcome = (typeof MESSAGE_OUTCOMES)[number];

const id = z.string().regex(/^[0-9a-f]{24}$/, 'Not an id');

// ---------- Pairing (the only unsigned request) ----------

export const PAIRING_CODE = /^[A-Z2-9]{4}-?[A-Z2-9]{4}-?[A-Z2-9]{4}$/;
export const pairRequest = z.object({
    code: z.string().trim().toUpperCase().regex(PAIRING_CODE, 'Not a pairing code'),
    // The bridge's Ed25519 public key: SPKI DER, base64.
    publicKey: z.string().min(40).max(200),
    version: z.string().max(40).default(''),
    hostname: z.string().max(255).default(''),
});
export type PairRequest = z.input<typeof pairRequest>;
export const pairResponse = z.object({ bridgeId: id, name: z.string() });
export type PairResponse = z.infer<typeof pairResponse>;

// ---------- Configuration ----------

export const port = z.number().int().min(1).max(65535);
// tcp-server: the bridge listens and the analyzer connects to it.
// tcp-client: the bridge connects to the analyzer.
export const transport = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('tcp-server'), host: z.string().trim().max(255).default(''), port }),
    z.object({ kind: z.literal('tcp-client'), host: z.string().trim().min(1).max(255), port }),
]);
export type Transport = z.infer<typeof transport>;

export const instrumentConfig = z.object({
    id,
    name: z.string(),
    driver: z.enum(PROTOCOLS),
    transport,
    active: z.boolean(),
});
export type InstrumentConfig = z.infer<typeof instrumentConfig>;

export const bridgeConfig = z.object({
    version: z.string(),
    bridge: z.object({ id, name: z.string() }),
    instruments: z.array(instrumentConfig),
});
export type BridgeConfig = z.infer<typeof bridgeConfig>;

// ---------- Heartbeat ----------

export const CONNECTION_STATES = ['listening', 'connecting', 'connected', 'disconnected', 'error', 'unsupported'] as const;
export const instrumentState = z.object({
    id,
    state: z.enum(CONNECTION_STATES),
    // An error's text, such as "address in use". Never message content.
    detail: z.string().max(200).default(''),
    since: z.iso.datetime(),
});
export type InstrumentState = z.infer<typeof instrumentState>;

export const pollRequest = z.object({
    version: z.string().max(40),
    queue: z.object({
        pending: z.number().int().nonnegative(),
        oldestPendingAt: z.iso.datetime().nullable(),
    }),
    instruments: z.array(instrumentState).max(200),
});
export type PollRequest = z.infer<typeof pollRequest>;

export const pollResponse = z.object({
    // Changes whenever this bridge's instruments change: fetch the config again.
    configVersion: z.string(),
    serverTime: z.iso.datetime(),
});
export type PollResponse = z.infer<typeof pollResponse>;

// ---------- Messages from analyzers ----------

export const MAX_RAW = 1_000_000;
export const MAX_PUSH = 50;
// A request body the API takes from the bridge; Vercel's limit is 4.5 MB.
export const MAX_PUSH_BYTES = 2_000_000;

export const pushedMessage = z.object({
    // The bridge's own id for the message: a re-sent push returns the same outcome.
    queueId: z.string().regex(/^[0-9a-f-]{16,64}$/),
    instrument: id,
    protocol: z.enum(PROTOCOLS),
    receivedAt: z.iso.datetime(),
    raw: z.string().min(1).max(MAX_RAW),
});
export type PushedMessage = z.infer<typeof pushedMessage>;
export const pushRequest = z.object({ messages: z.array(pushedMessage).min(1).max(MAX_PUSH) });

// received: stored but not yet processed (the server is still at it, or
// stopped half way); the bridge sends it again later.
export const PUSH_STATUSES = [...MESSAGE_OUTCOMES, 'received'] as const;
export type PushStatus = (typeof PUSH_STATUSES)[number];
export const pushOutcome = z.object({
    queueId: z.string(),
    status: z.enum(PUSH_STATUSES),
    code: z.string().optional(),
    message: z.string().optional(),
});
export type PushOutcome = z.infer<typeof pushOutcome>;
export const pushResponse = z.object({ outcomes: z.array(pushOutcome) });
