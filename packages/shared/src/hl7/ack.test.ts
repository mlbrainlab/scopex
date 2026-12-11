import { describe, expect, test } from 'vitest';
import { buildAck, hl7Now } from './ack.ts';
import { parseMessage } from './message.ts';

describe('acknowledgements', () => {
    const msg = parseMessage('MSH|^~\\&|HEMA|LAB1|SCOPEX|MAIN|20261211093000||ORU^R01^ORU_R01|C42|P|2.5.1\rOBR|1||X\r');
    const at = new Date('2026-12-11T09:30:05Z');

    test('AA names the message’s control ID, with sender and receiver swapped', () => {
        expect(buildAck(msg, { code: 'AA', controlId: 'A1', at })).toBe('MSH|^~\\&|SCOPEX|MAIN|HEMA|LAB1|20261211093005+0000||ACK^R01|A1|P|2.5.1\rMSA|AA|C42\r');
    });

    test('AR carries an escaped text', () => {
        const ack = buildAck(msg, { code: 'AR', text: 'Disk|full', controlId: 'A2', at });
        expect(ack.split('\r')[1]).toBe('MSA|AR|C42|Disk\\F\\full');
        expect(parseMessage(ack).segments[1]!.fields[3]).toBe('Disk\\F\\full');
    });

    test('another encoding is kept', () => {
        const other = parseMessage('MSH#$*@!#A#B#C#D#2026##ORU$R01#X9#P#2.3\r');
        expect(buildAck(other, { code: 'AA', controlId: 'A3', at })).toBe('MSH#$*@!#C#D#A#B#20261211093005+0000##ACK$R01#A3#P#2.3\rMSA#AA#X9\r');
    });

    test('hl7Now is UTC with an offset', () => {
        expect(hl7Now(at)).toBe('20261211093005+0000');
    });
});
