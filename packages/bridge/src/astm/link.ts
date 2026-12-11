// ASTM E1381 (CLSI LIS1-A) low-level protocol, both directions.
//
// A transfer: the sender sends ENQ; the receiver answers ACK. Then frames,
// each STX, frame number (1–7, then 0, 1, …), up to 240 bytes of text,
// ETB (more of this record follows) or ETX (the record ends), a two-digit
// hex checksum, CR, LF. The receiver answers each frame ACK, or NAK when it
// is damaged; the sender sends it again, up to 6 times. EOT ends the transfer.
//
// The analyzer's message is only acknowledged once it is safe: the frame that
// completes its terminator (L) record gets its ACK after onMessage stored the
// message, and a NAK when that failed, so the analyzer sends it again.
//
// Contention: when both sides send ENQ at once, the analyzer wins. The
// bridge waits 20 seconds before trying to send again.

export const ENQ = 0x05;
export const ACK = 0x06;
export const NAK = 0x15;
export const EOT = 0x04;
export const STX = 0x02;
export const ETX = 0x03;
export const ETB = 0x17;
export const CR = 0x0d;
export const LF = 0x0a;

export const FRAME_TEXT_MAX = 240;
// A message bigger than this is refused, frame by frame, until the analyzer gives up.
export const MESSAGE_MAX = 1_000_000;

// Bytes are read as latin1: every byte stays one character, so checksums,
// lengths and the text Scopex receives all agree.
const ENCODING = 'latin1';

// The sum of the bytes from the frame number to ETX or ETB, modulo 256, as
// two upper-case hex digits.
export function checksum(bytes: Uint8Array): string {
    let sum = 0;
    for (const b of bytes) sum = (sum + b) & 0xff;
    return sum.toString(16).toUpperCase().padStart(2, '0');
}

// A message (records separated by CR, LF or CR LF) as frames numbered from
// 1; each record ends in its own ETX frame.
export function buildFrames(message: string): Buffer[] {
    const frames: Buffer[] = [];
    let fn = 1;
    for (const record of message.split(/\r\n|\r|\n/).filter((r) => r.length)) {
        const bytes = Buffer.from(`${record}\r`, ENCODING);
        for (let at = 0; at < bytes.length; at += FRAME_TEXT_MAX) {
            const chunk = bytes.subarray(at, at + FRAME_TEXT_MAX);
            const end = at + FRAME_TEXT_MAX >= bytes.length ? ETX : ETB;
            const body = Buffer.concat([Buffer.from(String(fn), 'ascii'), chunk, Buffer.from([end])]);
            frames.push(Buffer.concat([Buffer.from([STX]), body, Buffer.from(checksum(body), 'ascii'), Buffer.from([CR, LF])]));
            fn = (fn + 1) % 8;
        }
    }
    return frames;
}

export interface ByteStream {
    write(chunk: Buffer): unknown;
    on(event: 'data', listener: (chunk: Buffer) => void): unknown;
}

export interface LinkLog {
    info(obj: object, msg: string): void;
    warn(obj: object, msg: string): void;
}

export interface LinkOptions {
    // Stores a whole message; false (or a throw) means it couldn't be stored.
    onMessage: (text: string) => boolean;
    log: LinkLog;
    context?: object;
    // How long the sender waits for an answer, and the receiver for the next frame.
    replyTimeoutMs?: number;
    receiveTimeoutMs?: number;
    // How long the bridge waits after a NAK to its ENQ, and after contention.
    busyRetryMs?: number;
    contentionWaitMs?: number;
    // Told when a message given to send() was delivered, or dropped.
    onSent?: (message: string, delivered: boolean) => void;
}

type Phase = 'idle' | 'receiving' | 'enquiring' | 'sending';

export class AstmLink {
    private readonly stream: ByteStream;
    private readonly opts: Required<Omit<LinkOptions, 'context' | 'onSent'>> & Pick<LinkOptions, 'onSent'> & { context: object };
    private phase: Phase = 'idle';
    private timer: NodeJS.Timeout | null = null;
    private holdTimer: NodeJS.Timeout | null = null;
    private holdUntil = 0;
    private closed = false;

    // Receiving.
    private frame: number[] | null = null;
    private tail = -1; // bytes still to come after ETX/ETB: checksum, CR, LF
    private lastFn = -1;
    private partial = '';
    private records: string[] = [];
    private size = 0;

    // Sending.
    private readonly outbox: string[] = [];
    private frames: Buffer[] = [];
    private index = 0;
    private retries = 0;
    private enquiries = 0;

    constructor(stream: ByteStream, options: LinkOptions) {
        this.stream = stream;
        this.opts = {
            replyTimeoutMs: 15_000,
            receiveTimeoutMs: 30_000,
            busyRetryMs: 10_000,
            contentionWaitMs: 20_000,
            context: {},
            ...options,
        };
        stream.on('data', (chunk) => {
            for (const byte of chunk) this.byte(byte);
        });
    }

    // Queues a message to send to the analyzer, such as a host-query answer.
    send(message: string) {
        this.outbox.push(message);
        this.trySend();
    }

    close() {
        this.closed = true;
        this.clear();
        if (this.holdTimer) clearTimeout(this.holdTimer);
    }

    get busy() {
        return this.phase !== 'idle';
    }

    private write(...bytes: number[]) {
        if (!this.closed) this.stream.write(Buffer.from(bytes));
    }

    private clear() {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
    }

    private wait(ms: number, then: () => void) {
        this.clear();
        this.timer = setTimeout(then, ms);
    }

    private byte(b: number) {
        if (this.closed) return;
        if (this.phase === 'receiving') return this.receiveByte(b);
        if (this.phase === 'enquiring') return this.enquiryAnswer(b);
        if (this.phase === 'sending') return this.frameAnswer(b);
        // Idle: only an ENQ starts anything.
        if (b === ENQ) this.startReceiving();
    }

    // ---------- Receiving ----------

    private startReceiving() {
        this.phase = 'receiving';
        this.lastFn = -1; // none yet: the first frame is number 1
        this.frame = null;
        this.partial = '';
        this.records = [];
        this.size = 0;
        this.write(ACK);
        this.wait(this.opts.receiveTimeoutMs, () => this.receiveTimedOut());
    }

    private receiveTimedOut() {
        if (this.records.length || this.partial) this.opts.log.warn(this.opts.context, 'ASTM: the analyzer stopped mid-message; the part received is dropped, and it will send the message again');
        this.toIdle();
    }

    private receiveByte(b: number) {
        if (this.frame) {
            this.frame.push(b);
            if (this.tail > 0) {
                this.tail -= 1;
                if (this.tail === 0) this.endFrame();
            } else if (b === ETX || b === ETB) {
                this.tail = 4;
            } else if (this.frame.length > FRAME_TEXT_MAX + 8) {
                this.frame = null;
                this.write(NAK);
            }
            return;
        }
        if (b === STX) {
            this.frame = [];
            this.tail = 0;
        } else if (b === EOT) {
            this.endTransfer();
        } else if (b === ENQ) {
            // The analyzer started again: whatever came before is dropped.
            if (this.records.length || this.partial) this.opts.log.warn(this.opts.context, 'ASTM: the analyzer restarted mid-message');
            this.startReceiving();
        }
    }

    // A whole frame: frame number, text, ETX/ETB, checksum, CR, LF.
    private endFrame() {
        const f = Buffer.from(this.frame ?? []);
        this.frame = null;
        this.wait(this.opts.receiveTimeoutMs, () => this.receiveTimedOut());
        const end = f[f.length - 5];
        const body = f.subarray(0, f.length - 4);
        const fn = Number(String.fromCharCode(f[0] ?? 0));
        const sumOk = f.subarray(f.length - 4, f.length - 2).toString('ascii').toUpperCase() === checksum(body);
        if (!sumOk || Number.isNaN(fn) || (end !== ETX && end !== ETB)) {
            this.write(NAK);
            return;
        }
        // Our ACK was lost and the analyzer sent the same frame again.
        if (fn === this.lastFn) {
            this.write(ACK);
            return;
        }
        if (fn !== (this.lastFn === -1 ? 1 : (this.lastFn + 1) % 8)) {
            this.write(NAK);
            return;
        }
        const text = body.subarray(1, body.length - 1).toString(ENCODING);
        if (this.size + text.length > MESSAGE_MAX) {
            this.opts.log.warn(this.opts.context, 'ASTM: refused a message over 1 MB');
            this.write(NAK);
            return;
        }
        // Worked out first, kept only once the frame is acknowledged.
        let partial = this.partial + text;
        let records = this.records;
        let complete: string[] | null = null;
        if (end === ETX) {
            records = [...records];
            for (const record of partial.split(/\r\n|\r|\n/).filter((r) => r.trim())) {
                records.push(record);
                if (record.trimStart()[0]?.toUpperCase() === 'L') {
                    complete = records;
                    records = [];
                }
            }
            partial = '';
        }
        if (complete && !this.store(complete)) {
            this.write(NAK);
            return;
        }
        this.partial = partial;
        this.records = records;
        this.size += text.length;
        if (complete) this.size = 0;
        this.lastFn = fn;
        this.write(ACK);
    }

    private store(records: string[]): boolean {
        try {
            return this.opts.onMessage(`${records.join('\r')}\r`);
        } catch (err) {
            this.opts.log.warn({ ...this.opts.context, err: (err as Error).message }, 'ASTM: could not store a message; the analyzer is asked to send it again');
            return false;
        }
    }

    private endTransfer() {
        // Every frame was acknowledged, so the analyzer won't send these
        // again: keep them even without their terminator record.
        const rest = [...this.records, ...this.partial.split(/\r\n|\r|\n/).filter((r) => r.trim())];
        if (rest.length) {
            this.opts.log.warn(this.opts.context, 'ASTM: a message ended without its terminator (L) record; it is kept as received');
            this.store(rest);
        }
        this.toIdle();
    }

    private toIdle() {
        this.clear();
        this.phase = 'idle';
        this.frame = null;
        this.partial = '';
        this.records = [];
        this.size = 0;
        this.trySend();
    }

    // ---------- Sending ----------

    private trySend() {
        if (this.closed || this.phase !== 'idle' || !this.outbox.length) return;
        const wait = this.holdUntil - Date.now();
        if (wait > 0) {
            if (!this.holdTimer) {
                this.holdTimer = setTimeout(() => {
                    this.holdTimer = null;
                    this.trySend();
                }, wait);
            }
            return;
        }
        this.phase = 'enquiring';
        this.enquiries += 1;
        this.write(ENQ);
        this.wait(this.opts.replyTimeoutMs, () => {
            this.write(EOT);
            this.backOff(this.opts.busyRetryMs);
        });
    }

    private backOff(ms: number) {
        this.clear();
        this.phase = 'idle';
        if (this.enquiries >= 6) {
            this.sent(false);
            this.enquiries = 0;
            this.opts.log.warn(this.opts.context, 'ASTM: the analyzer didn’t accept a message from the bridge; it is dropped');
        }
        this.holdUntil = Date.now() + ms;
        this.trySend();
    }

    private enquiryAnswer(b: number) {
        if (b === ACK) {
            this.enquiries = 0;
            this.phase = 'sending';
            this.frames = buildFrames(this.outbox[0] ?? '');
            this.index = 0;
            this.retries = 0;
            this.sendFrame();
        } else if (b === NAK) {
            this.backOff(this.opts.busyRetryMs);
        } else if (b === ENQ) {
            // Contention: the analyzer goes first. It sends ENQ again shortly.
            this.enquiries = Math.max(0, this.enquiries - 1);
            this.backOff(this.opts.contentionWaitMs);
        }
    }

    private sendFrame() {
        const frame = this.frames[this.index];
        if (!frame) return this.finishSending();
        if (!this.closed) this.stream.write(frame);
        this.wait(this.opts.replyTimeoutMs, () => {
            this.opts.log.warn(this.opts.context, 'ASTM: the analyzer stopped answering; the message to it is dropped');
            this.giveUp();
        });
    }

    private frameAnswer(b: number) {
        // EOT in answer to a frame accepts it and asks the sender to stop
        // soon; the rest of the message is still sent.
        if (b === ACK || b === EOT) {
            this.index += 1;
            this.retries = 0;
            this.sendFrame();
        } else if (b === NAK) {
            this.retries += 1;
            if (this.retries >= 6) {
                this.opts.log.warn(this.opts.context, 'ASTM: the analyzer refused a frame 6 times; the message to it is dropped');
                this.giveUp();
            } else {
                this.sendFrame();
            }
        }
    }

    private finishSending() {
        this.sent(true);
        this.write(EOT);
        this.toIdle();
    }

    private giveUp() {
        this.sent(false);
        this.write(EOT);
        this.toIdle();
    }

    private sent(delivered: boolean) {
        const message = this.outbox.shift();
        if (message !== undefined) this.opts.onSent?.(message, delivered);
    }
}
