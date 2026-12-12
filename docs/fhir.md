# FHIR R4

Scopex offers its data over FHIR R4 to other systems, such as an EMR or a data warehouse, at

```
https://<your Scopex address>/fhir/r4
```

It is read-only: read and search of **Patient**, **ServiceRequest** (ordered tests), **DiagnosticReport** and **Observation** (released results). Only JSON (`application/fhir+json`).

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

Results come oldest first; follow the Bundle's `next` link for more. A page can hold fewer than `_count` entries, or none, and still have a `next` link: a search that skips most records stops early rather than reading the whole database. Keep following `next` until there is none. A parameter Scopex doesn't support, a modifier (such as `family:exact`) or a parameter given twice is refused with an OperationOutcome rather than ignored, so a typing mistake never returns every patient.

## ServiceRequest: an ordered test

Each test (panel) of an order is one ServiceRequest, with id `<order id>-<test code>` (an `_` in a test code becomes `.`).

- `requisition`: the accession number (system `urn:scopex:accession`).
- `identifier`: the EMR's placer order number (type `PLAC`), for tests ordered by an EMR.
- `code`: the test code (system `urn:scopex:test`) and name.
- `status`: `active` until its results are released, then `completed`; `revoked` when the order is cancelled.
- `subject`, `authoredOn`, `priority`, and `requester` (the clinician's name as typed).

| Parameter | |
|---|---|
| `_id` | ServiceRequest ids |
| `patient`, `subject` | `Patient/<id>` or `<id>` |
| `requisition` | The accession number |
| `identifier` | The placer order number |
| `code` | The test code, such as `CBC` |
| `status` | `active`, `completed`, `revoked` |
| `authored` | The day the order was placed, as for `issued` below |

## DiagnosticReport: a test's released results

One per released test, with the order's id as `basedOn` and `identifier` `<accession>-<test code>`. `issued` is when it was verified, `effectiveDateTime` when the specimen was collected, `result` lists its Observations, and the reviewer's comment is the `conclusion`. `status` is `final`, or `corrected` after a correction is verified; `meta.versionId` counts the versions.

| Parameter | |
|---|---|
| `_id`, `patient`, `subject` | |
| `identifier` | `<accession>-<test code>` |
| `code` | The test code |
| `based-on` | `ServiceRequest/<id>` |
| `category` | `LAB` |
| `issued` | A day, month or year, or an instant, with `ge`, `gt`, `le`, `lt` |

## Observation: one result

The id is the report's id and a hash of the result's name; it stays the same through corrections, so a corrected result replaces the one a system already has.

- `code`: the LOINC code when the catalogue gives one (system `http://loinc.org`), and always the lab's own name for it (system `urn:scopex:analyte`).
- `valueQuantity` for numbers (with `comparator` for results such as `<5`), else `valueString`. The unit is the catalogue's text: it is not claimed to be UCUM.
- `interpretation`: the flag (`N`, `L`, `H`, `LL`, `HH`, `A`; HL7 v3 ObservationInterpretation codes).
- `referenceRange`: the range used for this patient when the result was entered.
- `status`, `meta.versionId`, `issued` and `effectiveDateTime` as for the report.

| Parameter | |
|---|---|
| `_id`, `patient`, `subject`, `based-on` | |
| `code` | `http://loinc.org|718-7`, `urn:scopex:analyte|Hemoglobin`, or a bare code (either) |
| `category` | `laboratory` |
| `date` | The collection time (or, without one, the release time), as for `issued` |

## What is never offered

- Results that aren't released (drafts, results awaiting review). While a correction is under review, the results released before it are offered.
- Historical records (orders imported from an earlier system, and their results), unless **Export historical records** is on in lab settings. A patient known only from historical records is hidden too.
- Legacy free-text reports from before Phase 2.

## The audit log

Each token given out, and each read or search, is recorded in the audit log: the client, the resource type and how many were returned. Never names, MRNs or search values. The request log records the path without the query string.

## On Vercel

`vercel.json` sends `/fhir/*` to the same function as `/api/*`. The FHIR base address comes from `BETTER_AUTH_URL`: set it to the address clients use, since the token address in `aud` must match it exactly.
