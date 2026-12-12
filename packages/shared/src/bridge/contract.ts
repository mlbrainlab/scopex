import { z } from 'zod';

// What the lab bridge and the API say to each other. The bridge only makes
// outbound HTTPS requests to /api/v1/bridge/*, each one signed with its own
// key (see sign.ts); the API never opens a connection to the lab.

export const PROTOCOLS = ['hl7', 'astm'] as const;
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
export const BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200] as const;
// tcp-server: the bridge listens and the analyzer connects to it.
// tcp-client: the bridge connects to the analyzer.
// serial: an RS-232 port on the bridge computer (/dev/ttyUSB0, COM3).
export const transport = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('tcp-server'), host: z.string().trim().max(255).default(''), port }),
    z.object({ kind: z.literal('tcp-client'), host: z.string().trim().min(1).max(255), port }),
    z.object({
        kind: z.literal('serial'),
        path: z
            .string()
            .trim()
            .min(1)
            .max(255)
            .regex(/^[^\0\r\n]+$/),
        baudRate: z.union(BAUD_RATES.map((b) => z.literal(b))).default(9600),
        dataBits: z.union([z.literal(7), z.literal(8)]).default(8),
        parity: z.enum(['none', 'even', 'odd']).default('none'),
        stopBits: z.union([z.literal(1), z.literal(2)]).default(1),
    }),
]);
export type Transport = z.infer<typeof transport>;

export const instrumentConfig = z.object({
    id,
    name: z.string(),
    driver: z.enum(PROTOCOLS),
    transport,
    active: z.boolean(),
    // ASTM analyzers that ask which tests to run for a tube.
    hostQuery: z.boolean().default(false),
    // For host queries: the analyzer's codes for each catalogue test.
    orderCodes: z.record(z.string(), z.array(z.string())).default({}),
});
export type InstrumentConfig = z.infer<typeof instrumentConfig>;

// An EMR interface the bridge listens for: the EMR connects and sends
// orders (ORM^O01, OML^O21) over MLLP. allowFrom: the addresses it may
// connect from (empty: any).
export const endpointConfig = z.object({
    id,
    name: z.string(),
    active: z.boolean(),
    ordersIn: z.object({ host: z.string().trim().max(255).default(''), port, allowFrom: z.array(z.string().max(64)).max(20).default([]) }).nullable(),
});
export type EndpointConfig = z.infer<typeof endpointConfig>;

// Instruments and endpoints are read one by one: an older bridge reports one
// it doesn't understand as unsupported and keeps running the others.
export const bridgeConfig = z.object({
    version: z.string(),
    bridge: z.object({ id, name: z.string() }),
    instruments: z.array(z.unknown()),
    endpoints: z.array(z.unknown()).default([]),
});
export type BridgeConfig = Omit<z.infer<typeof bridgeConfig>, 'instruments' | 'endpoints'> & { instruments: unknown[]; endpoints: unknown[] };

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

// What a bridge can do beyond analyzers. Scopex sends print jobs only to a
// bridge that says it can print; emr-orders: it listens for EMR orders;
// emr-results: it sends results to EMRs (MLLP, or files in a folder);
// emr-sftp: also to an SFTP server (older bridges say nothing).
export const BRIDGE_FEATURES = ['print', 'emr-orders', 'emr-results', 'emr-sftp'] as const;

// The bridge's own SSH public key (OpenSSH, Ed25519), for SFTP servers to
// let it in. Its private key never leaves the bridge.
export const SSH_PUBLIC_KEY = /^ssh-ed25519 [A-Za-z0-9+/]{68}(?: [A-Za-z0-9._@-]{0,40})?$/;
// An SFTP server's host key, as ssh-keygen -l shows it.
export const HOST_KEY = /^SHA256:[A-Za-z0-9+/]{43}$/;

export const pollRequest = z.object({
    version: z.string().max(40),
    features: z.array(z.string().max(40)).max(20).default([]),
    queue: z.object({
        pending: z.number().int().nonnegative(),
        oldestPendingAt: z.iso.datetime().nullable(),
    }),
    instruments: z.array(instrumentState).max(200),
    sshKey: z.string().regex(SSH_PUBLIC_KEY).optional(),
});
export type PollRequest = z.infer<typeof pollRequest>;

export const pollResponse = z.object({
    // Changes whenever this bridge's instruments change: fetch the config again.
    configVersion: z.string(),
    serverTime: z.iso.datetime(),
    // Only for a bridge with host-query instruments: changes whenever its
    // order cache would; fetch the orders again.
    ordersStamp: z.string().optional(),
    // Jobs leased to this bridge: new ones, and ones it holds but hasn't
    // answered yet (in case the last answer never reached it). Read one by
    // one with printJob.
    jobs: z.array(z.unknown()).default([]),
    // Results for EMRs, the same way (read with delivery); only for a bridge
    // that says emr-results.
    deliveries: z.array(z.unknown()).default([]),
});
export type PollResponse = z.infer<typeof pollResponse>;

// ---------- Jobs: work Scopex gives the bridge ----------

export const MAX_ZPL = 1_000_000;
// Specimen labels for a printer on the lab network, as ZPL to send to its
// raw port (9100).
export const printJob = z.object({
    id,
    kind: z.literal('print_labels'),
    printer: z.object({ host: z.string().trim().min(1).max(255), port }),
    zpl: z.string().min(1).max(MAX_ZPL),
    labels: z.number().int().positive(),
});
export type PrintJob = z.infer<typeof printJob>;

export const jobAck = z.object({
    ok: z.boolean(),
    // Why it failed, such as "connection refused". Never label content.
    error: z.string().max(300).default(''),
});
export type JobAck = z.input<typeof jobAck>;
export const jobAckResponse = z.object({ status: z.string() });

// ---------- Deliveries: results for an EMR ----------

// A folder under the bridge's export folder: plain names, no "..".
export const EXPORT_FOLDER = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}(\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}){0,4}$/;
// A folder on an SFTP server: absolute or from the login folder, plain
// names, no "..".
export const SFTP_FOLDER = /^(\/|(\/?[A-Za-z0-9_-][A-Za-z0-9._-]{0,63})(\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}){0,7})$/;
export const SFTP_USER = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
// HL7 control IDs Scopex makes: also the file name of a file delivery.
export const CONTROL_ID = /^[A-Za-z0-9_-]{1,40}$/;

// An ORU^R01 to send: over MLLP to the EMR (then wait for its ACK naming
// controlId), or written as <controlId>.hl7 in a folder, here or on an SFTP
// server.
export const delivery = z.object({
    id,
    kind: z.literal('send_hl7'),
    target: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('mllp'), host: z.string().trim().min(1).max(255), port }),
        z.object({ kind: z.literal('file'), folder: z.string().regex(EXPORT_FOLDER) }),
        z.object({
            kind: z.literal('sftp'),
            host: z.string().trim().min(1).max(255),
            port,
            username: z.string().regex(SFTP_USER),
            folder: z.string().regex(SFTP_FOLDER),
            hostKey: z.string().regex(HOST_KEY),
        }),
    ]),
    controlId: z.string().regex(CONTROL_ID),
    hl7: z.string().min(1).max(MAX_ZPL),
});
export type Delivery = z.infer<typeof delivery>;

// accepted: the EMR answered AA (or CA), or the file was written.
// rejected: it answered AE, AR, CE or CR: sending again won't help.
// failed: no connection, no answer in time, or an answer for another
// message: tried again later. text: the EMR's reason, or the error.
// controlId: the message this answers (one sent again has a new one).
// unreachable: no connection to the EMR, or not tried because it was
// unreachable a moment ago: retried for days, not counted as an attempt.
export const deliveryAck = z.object({
    controlId: z.string().regex(CONTROL_ID),
    outcome: z.enum(['accepted', 'rejected', 'failed']),
    ackCode: z.string().max(2).default(''),
    text: z.string().max(300).default(''),
    unreachable: z.boolean().default(false),
});
export type DeliveryAck = z.input<typeof deliveryAck>;

// ---------- Messages from analyzers ----------

export const MAX_RAW = 1_000_000;
export const MAX_PUSH = 50;
// A request body the API takes from the bridge; Vercel's limit is 4.5 MB.
export const MAX_PUSH_BYTES = 2_000_000;

export const pushedMessage = z.object({
    // The bridge's own id for the message: a re-sent push returns the same outcome.
    queueId: z.string().regex(/^[0-9a-f-]{16,64}$/),
    // instrument: from an analyzer (the instrument's id); emr: orders from an
    // EMR interface (the endpoint's id, in the same field).
    channel: z.enum(['instrument', 'emr']).default('instrument'),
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

// ---------- Host query (ASTM analyzers asking which tests to run) ----------

// An open order as the bridge keeps it, for answering an analyzer when
// Scopex can't be reached. Only what the analyzer needs.
export const cachedOrder = z.object({
    // The specimen's barcode, then the accession.
    ids: z.array(z.string()).min(1),
    accession: z.string(),
    // Catalogue test codes for this specimen.
    panels: z.array(z.string()),
    priority: z.enum(['routine', 'urgent']),
    patient: z.object({
        mrn: z.string(),
        familyName: z.string(),
        givenName: z.string(),
        dob: z.string(),
        sex: z.string(),
    }),
});
export type CachedOrder = z.infer<typeof cachedOrder>;
export const ordersResponse = z.object({ stamp: z.string(), orders: z.array(cachedOrder) });
export type OrdersResponse = z.infer<typeof ordersResponse>;

export const queryRequest = z.object({
    instrument: id,
    ids: z.array(z.string().trim().min(1).max(80)).min(1).max(50),
});
export type QueryRequest = z.infer<typeof queryRequest>;
export const queryResponse = z.object({ orders: z.array(cachedOrder) });
