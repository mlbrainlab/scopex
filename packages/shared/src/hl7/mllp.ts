// MLLP, the framing HL7 v2 uses over TCP: each message is sent as
// <VT> message <FS><CR> (bytes 0x0b, then 0x1c 0x0d). The lab bridge reads
// analyzers with it now; Phase 5's EMR interface uses it too.

export const VT = 0x0b;
export const FS = 0x1c;
export const CR = 0x0d;

// The most one message may hold before the decoder gives up on it.
export const MAX_MLLP_MESSAGE = 1_000_000;

// A message framed for sending.
export function frameMllp(text: string): Buffer {
    return Buffer.concat([Buffer.from([VT]), Buffer.from(text, 'utf8'), Buffer.from([FS, CR])]);
}

// Reads framed messages from a stream that arrives in any size of chunk:
// one message over several chunks, several in one chunk. Bytes outside a
// frame (line noise, a stray CR) are dropped. A message that grows past
// MAX_MLLP_MESSAGE is dropped and reported through `onOversize`.
export class MllpDecoder {
    private parts: Buffer[] = [];
    private size = 0;
    private inFrame = false;
    // Saw FS; a CR next ends the message.
    private sawFs = false;

    private readonly onOversize: () => void;

    constructor(onOversize: () => void = () => {}) {
        this.onOversize = onOversize;
    }

    push(chunk: Buffer): string[] {
        const out: string[] = [];
        let start = 0;
        const keep = (end: number) => {
            if (end <= start) return;
            this.parts.push(chunk.subarray(start, end));
            this.size += end - start;
        };
        for (let i = 0; i < chunk.length; i++) {
            const byte = chunk[i]!;
            if (!this.inFrame) {
                if (byte === VT) {
                    this.inFrame = true;
                    start = i + 1;
                }
                continue;
            }
            if (this.sawFs) {
                this.sawFs = false;
                if (byte === CR) {
                    out.push(Buffer.concat(this.parts).toString('utf8'));
                    this.reset();
                    continue;
                }
                // An FS not followed by CR is part of the message.
                this.parts.push(Buffer.from([FS]));
                this.size += 1;
                start = i;
            }
            if (byte === FS) {
                keep(i);
                this.sawFs = true;
                start = i + 1;
            } else if (byte === VT) {
                // A new frame before this one ended: the old one was cut off.
                this.reset();
                this.inFrame = true;
                start = i + 1;
            }
        }
        if (this.inFrame && !this.sawFs) keep(chunk.length);
        if (this.size > MAX_MLLP_MESSAGE) {
            this.reset();
            this.onOversize();
        }
        return out;
    }

    private reset() {
        this.parts = [];
        this.size = 0;
        this.inFrame = false;
        this.sawFs = false;
    }
}
