import { randomBytes } from 'node:crypto';
import type { ByteStream } from '../astm/link.ts';
import { buildAck } from '@scopex/shared/hl7/ack';
import { parseMessage, type Message } from '@scopex/shared/hl7/message';
import { MllpDecoder, frameMllp } from '@scopex/shared/hl7/mllp';
import type { Channel, Queue } from '../queue.ts';
import type { Log } from '../log.ts';

// HL7 v2 over MLLP. Each message is written to the queue first; only then
// does the analyzer get an AA (accepted). If it can't be written, the
// analyzer gets AR (rejected) and sends it again. A message too broken to
// read gets no answer: there is no control ID to answer; it is still queued,
// so Scopex records the error.

export interface Hl7Session {
    instrumentId: string;
    // emr: orders from an EMR interface (instrumentId is the endpoint's id).
    channel?: Channel;
    queue: Queue;
    log: Log;
    // Called after a message is queued, to start an upload.
    onQueued: () => void;
}

const ackId = () => `SX${randomBytes(6).toString('hex').toUpperCase()}`;

export function hl7Session(socket: ByteStream, { instrumentId, channel = 'instrument', queue, log, onQueued }: Hl7Session) {
    const decoder = new MllpDecoder(() => log.warn({ instrument: instrumentId }, 'dropped an HL7 message over 1 MB'));
    socket.on('data', (chunk: Buffer) => {
        for (const text of decoder.push(chunk)) receive(text);
    });

    function receive(text: string) {
        let msg: Message | null = null;
        try {
            msg = parseMessage(text);
        } catch {
            log.warn({ instrument: instrumentId }, 'received an HL7 message that couldn’t be read');
        }
        try {
            queue.add(instrumentId, 'hl7', text, new Date(), channel);
        } catch (err) {
            log.error({ instrument: instrumentId, err: (err as Error).message }, 'could not store a message; the analyzer is asked to send it again');
            if (msg) socket.write(frameMllp(buildAck(msg, { code: 'AR', text: 'Could not store the message', controlId: ackId() })));
            return;
        }
        if (msg) socket.write(frameMllp(buildAck(msg, { code: 'AA', controlId: ackId() })));
        log.info({ instrument: instrumentId }, 'message received');
        onQueued();
    }
}
