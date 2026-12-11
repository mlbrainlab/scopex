import { parseAstm, queriedSpecimens, type AstmMessage } from '@scopex/shared/astm/records';
import { AstmLink, type ByteStream } from '../astm/link.ts';
import type { Queue } from '../queue.ts';
import type { Log } from '../log.ts';

// ASTM analyzers, over TCP or a serial port. A message with orders or
// results is written to the queue, and only then acknowledged (see
// AstmLink). A request (Q) for a tube's tests is answered when host query
// is on for the instrument; the answer goes back once the analyzer has
// finished sending.

export interface AstmSession {
    instrumentId: string;
    queue: Queue;
    log: Log;
    onQueued: () => void;
    // The answer to a host query, or null to send none.
    hostQuery?: (ids: string[]) => Promise<string | null>;
}

export function astmSession(stream: ByteStream, { instrumentId, queue, log, onQueued, hostQuery }: AstmSession): AstmLink {
    const context = { instrument: instrumentId };
    const link: AstmLink = new AstmLink(stream, {
        log,
        context,
        onMessage(text) {
            let message: AstmMessage | null = null;
            try {
                message = parseAstm(text);
            } catch {
                log.warn(context, 'received an ASTM message that couldn’t be read');
            }
            const types = new Set(message?.records.map((r) => r.type));
            const ids = message ? queriedSpecimens(message) : [];
            // Unreadable messages are queued too, so Scopex records the error.
            // A header and terminator alone (some analyzers send them to
            // check the link) carry nothing to record.
            if (!message || ['P', 'O', 'R', 'C', 'M'].some((t) => types.has(t))) {
                queue.add(instrumentId, 'astm', text);
                log.info(context, 'message received');
                onQueued();
            }
            if (ids.length) {
                if (!hostQuery) {
                    log.info(context, 'host query received, but it isn’t turned on for this instrument');
                } else {
                    hostQuery(ids)
                        .then((answer) => answer && link.send(answer))
                        .catch((err: Error) => log.warn({ ...context, err: err.message }, 'could not answer a host query'));
                }
            }
            return true;
        },
    });
    return link;
}
