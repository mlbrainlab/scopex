import { describe, expect, test } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { HEADERS, checkSignature, readPublicKey, signRequest, signingString } from './sign.ts';
import { instrumentConfig, pairRequest, pushRequest, transport } from './contract.ts';

describe('signed requests', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

    test('a signature checks against the same request only', () => {
        const h = signRequest(privateKey, 'b1', 'POST', '/api/v1/bridge/poll', '{"a":1}');
        const signed = signingString('POST', '/api/v1/bridge/poll', h[HEADERS.timestamp]!, h[HEADERS.nonce]!, '{"a":1}');
        const key = readPublicKey(spki);
        expect(checkSignature(key, signed, h[HEADERS.signature]!)).toBe(true);
        expect(checkSignature(key, signed.replace('poll', 'config'), h[HEADERS.signature]!)).toBe(false);
        expect(checkSignature(key, signingString('POST', '/api/v1/bridge/poll', h[HEADERS.timestamp]!, h[HEADERS.nonce]!, '{"a":2}'), h[HEADERS.signature]!)).toBe(false);
        expect(checkSignature(key, signed, 'not base64 at all')).toBe(false);
    });

    test('only Ed25519 public keys are read', () => {
        const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
        expect(() => readPublicKey(ec)).toThrow();
        expect(() => readPublicKey('AAAA')).toThrow();
    });

    test('contract schemas: pairing codes and pushes', () => {
        expect(pairRequest.parse({ code: 'abcd-efgh-jkmn', publicKey: spki }).code).toBe('ABCD-EFGH-JKMN');
        expect(pairRequest.safeParse({ code: 'short', publicKey: spki }).success).toBe(false);
        const message = { queueId: '0f8fad5b-d9cb-469f-a165-70867728950e', instrument: '0123456789abcdef01234567', protocol: 'hl7', receivedAt: new Date().toISOString(), raw: 'MSH' };
        expect(pushRequest.safeParse({ messages: [message] }).success).toBe(true);
        expect(pushRequest.safeParse({ messages: Array(51).fill(message) }).success).toBe(false);
        expect(pushRequest.safeParse({ messages: [{ ...message, protocol: 'astm' }] }).success).toBe(true);
        expect(pushRequest.safeParse({ messages: [{ ...message, protocol: 'poct1a' }] }).success).toBe(false);
        // Serial ports: sensible defaults; no line breaks in the device path.
        const serial = instrumentConfig.parse({ id: '0123456789abcdef01234567', name: 'Chem', driver: 'astm', active: true, transport: { kind: 'serial', path: 'COM3' } });
        expect(serial).toMatchObject({ hostQuery: false, orderCodes: {}, transport: { baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1 } });
        expect(transport.safeParse({ kind: 'serial', path: '/dev/ttyS0\nX' }).success).toBe(false);
        expect(transport.safeParse({ kind: 'serial', path: 'COM3', baudRate: 1234 }).success).toBe(false);
    });
});
