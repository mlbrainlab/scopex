import { randomBytes } from 'node:crypto';
import type { ByteStream } from '../astm/link.ts';
import { buildAck } from '@scopex/shared/hl7/ack';
import { parseMessage, value, type Message } from '@scopex/shared/hl7/message';
import { queriedIds, queryResponse, workOrder } from '../hl7/hostQuery.ts';
import type { CodesFor, QueryAnswer } from '../astm/hostQuery.ts';
import { MllpDecoder, frameMllp } from '@scopex/shared/hl7/mllp';
import type { Channel, Queue } from '../queue.ts';
import type { Log } from '../log.ts';

// HL7 v2 over MLLP. Each message is written to the queue first; only then
// does the analyzer get an AA (accepted). If it can't be written, the
// analyzer gets AR (rejected) and sends it again. A message too broken to
// read gets no answer: there is no control ID to answer; it is still queued,
// so Scopex records the error.
//
// With host query on, a QBP^Q11 is answered instead of queued (see
// hl7/hostQuery.ts); the analyzer's answers to the work sent (ORL^O34, ACK)
// are only logged.

export interface Hl7Session {
    instrumentId: string;
    // emr: orders from an EMR interface (instrumentId is the endpoint's id).
    channel?: Channel;
    queue: Queue;
    log: Log;
    // Called after a message is queued, to start an upload.
    onQueued: () => void;
    // Looks up the open orders for specimen IDs (Scopex, else the cache).
    hostQuery?: (ids: string[]) => Promise<{ answers: QueryAnswer[]; codesFor: CodesFor }>;
}

const ackId = () => `SX${randomBytes(6).toString('hex').toUpperCase()}`;

export function hl7Session(socket: ByteStream, { instrumentId, channel = 'instrument', queue, log, onQueued, hostQuery }: Hl7Session) {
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
        const type = msg ? value(msg.segments[0], 9, msg.encoding) : '';
        // The analyzer's answer to work this bridge sent: nothing to record.
        if (channel === 'instrument' && (type === 'ORL' || type === 'ACK')) {
            log.info({ instrument: instrumentId, type }, 'analyzer acknowledged');
            return;
        }
        const ids = msg && channel === 'instrument' ? queriedIds(msg) : null;
        if (msg && ids && hostQuery) {
            answer(msg, ids);
            return;
        }
        if (ids) log.info({ instrument: instrumentId }, 'host query received, but it isn’t turned on for this instrument');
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

    async function answer(msg: Message, ids: string[]) {
        try {
            const { answers, codesFor } = ids.length ? await hostQuery!(ids) : { answers: [], codesFor: (p: string) => [p] };
            const found = answers.filter((a) => a.order);
            socket.write(frameMllp(queryResponse(msg, found.length > 0, ackId())));
            for (const a of found) {
                const work = workOrder(msg, a, codesFor, ackId());
                if (work) socket.write(frameMllp(work));
            }
        } catch (err) {
            log.warn({ instrument: instrumentId, err: (err as Error).message }, 'could not answer a host query');
            socket.write(frameMllp(buildAck(msg, { code: 'AE', text: 'The host query could not be answered', controlId: ackId() })));
        }
    }
}
