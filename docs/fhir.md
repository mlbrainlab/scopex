# FHIR R4

Scopex offers its data over FHIR R4 to other systems, such as an EMR or a data warehouse, at

```
https://<your Scopex address>/fhir/r4
```

It is read-only: read and search. Phase 6a offers **Patient**; ServiceRequest, DiagnosticReport and Observation follow in 6b. Only JSON (`application/fhir+json`).

## Signing in: SMART Backend Services

A system reads Scopex as itself, not as a person. It proves who it is with its own key pair, following [SMART Backend Services](https://hl7.org/fhir/smart-app-launch/backend-services.html):

1. The system makes a key pair: RSA of 2048 bits or more (signs with RS384) or EC P-384 (signs with ES384). The private key stays with the system.
2. An admin adds it under **Admin → FHIR clients**, pasting its **public** keys as a JWK set (`{"keys": [...]}`) and ticking what it may read. Scopex gives it a client ID. No password or shared secret is stored anywhere.
3. To read, the system asks the token address (shown on that page, `…/fhir/r4/auth/token`) for a token: `POST`, form-encoded, with
   - `grant_type=client_credentials`
   - `scope=system/Patient.read` (or `system/*.read`; SMART v2 `system/Patient.rs` is understood too)
   - `client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer`
   - `client_assertion`: a JWT signed with its private key, with `iss` and `sub` its client ID, `aud` the token address exactly, `exp` at most five minutes ahead, and a new `jti` each time.
4. It gets an access token for five minutes, and sends it as `Authorization: Bearer …`.

Scopex never fetches keys from an address (`jwks_uri` is not supported): paste them instead. Changing a client's keys, taking away what it may read, or turning it off ends its tokens at once. Failed token requests are limited per address.

The discovery documents need no token: `/fhir/r4/metadata` (the CapabilityStatement) and `/fhir/r4/.well-known/smart-configuration`.

### A token from Node.js

```js
import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const clientId = 'scopex-…'; // from Admin → FHIR clients
const tokenUrl = 'https://lab.example.org/fhir/r4/auth/token';
const key = createPrivateKey(readFileSync('fhir-client.key.pem')); // EC P-384
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const body = `${b64({ alg: 'ES384', typ: 'JWT' })}.${b64({ iss: clientId, sub: clientId, aud: tokenUrl, exp: Math.floor(Date.now() / 1000) + 300, jti: randomUUID() })}`;
const jwt = `${body}.${sign('sha384', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;

const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'system/Patient.read', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: jwt }),
});
const { access_token } = await res.json();
```

The public key to paste in Scopex, as a JWK set:

```js
import { createPublicKey } from 'node:crypto';
console.log(JSON.stringify({ keys: [{ ...createPublicKey(key).export({ format: 'jwk' }), alg: 'ES384' }] }));
```

## Patient

`GET /fhir/r4/Patient/<id>` and `GET /fhir/r4/Patient?…` (or `POST /fhir/r4/Patient/_search` with the same parameters as a form, which keeps names and dates out of the address).

A patient has the MRN (`identifier`, system `urn:scopex:mrn`, type `MR`), the name, the date of birth and the sex (`gender`). Nothing else: no phone number.

| Parameter | |
|---|---|
| `_id` | One or more ids, separated by commas |
| `identifier` | The MRN: `FHIR-1`, `|FHIR-1` or `urn:scopex:mrn|FHIR-1` |
| `family`, `given` | The start of the family or given name, any case |
| `name` | The start of any word of the name |
| `birthdate` | `1975-03-03`, `1975-03`, `1975`, or a full date with `ge`, `gt`, `le`, `lt`, `ne` |
| `gender` | `female`, `male`, `other`, `unknown`; several with commas |
| `_count` | Results per page: 50 by default, at most 200 |

Results come oldest first; follow the Bundle's `next` link for more. A parameter Scopex doesn't support, a modifier (such as `family:exact`) or a parameter given twice is refused with an OperationOutcome rather than ignored, so a typing mistake never returns every patient.

## What is never offered

- Results that aren't released (drafts, results awaiting review).
- Historical records (orders imported from an earlier system), unless **Export historical records** is on in lab settings. A patient known only from historical records is hidden too.
- Legacy free-text reports from before Phase 2.

## The audit log

Each token given out, and each read or search, is recorded in the audit log: the client, the resource type and how many were returned. Never names, MRNs or search values. The request log records the path without the query string.

## On Vercel

`vercel.json` sends `/fhir/*` to the same function as `/api/*`. The FHIR base address comes from `BETTER_AUTH_URL`: set it to the address clients use, since the token address in `aud` must match it exactly.
