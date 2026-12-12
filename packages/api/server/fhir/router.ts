import { VERSION } from '../version.ts';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type { CapabilityStatement, CapabilityStatementRestResource } from '@medplum/fhirtypes';
import { connectDb } from '../db.js';
import { audit } from '../audit.js';
import { logger } from '../logger.js';
import { fhirBase, FhirError, outcome, readSearch, searchset, send, tokenUrl } from './common.ts';
import { FHIR_RESOURCES, grantScopes, issueToken, OAuthError, TOKEN_SECONDS, tokenOwner, verifyAssertion } from './smart.ts';
import { PATIENT_SEARCH, readPatient, searchPatients } from './patient.ts';
import { DIAGNOSTIC_REPORT_SEARCH, OBSERVATION_SEARCH, readDiagnosticReport, readObservation, readServiceRequest, searchDiagnosticReports, searchObservations, searchServiceRequests, SERVICE_REQUEST_SEARCH } from './lab.ts';

// FHIR R4 at /fhir/r4: read and search, for systems that authenticate with
// SMART Backend Services. Apart from /api: no session cookie opens it, and
// its tokens open nothing else.

type Owner = NonNullable<Awaited<ReturnType<typeof tokenOwner>>>;
declare module 'express-serve-static-core' {
    interface Request {
        fhir?: Owner;
    }
}


const RESOURCES = {
    Patient: { read: readPatient, search: searchPatients, params: PATIENT_SEARCH },
    ServiceRequest: { read: readServiceRequest, search: searchServiceRequests, params: SERVICE_REQUEST_SEARCH },
    DiagnosticReport: { read: readDiagnosticReport, search: searchDiagnosticReports, params: DIAGNOSTIC_REPORT_SEARCH },
    Observation: { read: readObservation, search: searchObservations, params: OBSERVATION_SEARCH },
} as const;

const PARAM_TYPES: Record<string, 'date' | 'string' | 'reference' | 'token'> = {
    birthdate: 'date',
    authored: 'date',
    issued: 'date',
    date: 'date',
    family: 'string',
    given: 'string',
    name: 'string',
    patient: 'reference',
    subject: 'reference',
    'based-on': 'reference',
};

export function capabilityStatement(): CapabilityStatement {
    return {
        resourceType: 'CapabilityStatement',
        status: 'active',
        date: '2026-12-12',
        kind: 'instance',
        software: { name: 'Scopex', version: VERSION },
        implementation: { description: 'Scopex laboratory information system', url: fhirBase() },
        fhirVersion: '4.0.1',
        format: ['json'],
        rest: [
            {
                mode: 'server',
                security: {
                    service: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/restful-security-service', code: 'SMART-on-FHIR' }] }],
                    description: 'SMART Backend Services: client_credentials with a JWT signed by the client (RS384 or ES384), keys registered in Scopex.',
                    extension: [{ url: 'http://fhir-registry.smarthealthit.org/StructureDefinition/oauth-uris', extension: [{ url: 'token', valueUri: tokenUrl() }] }],
                },
                resource: Object.entries(RESOURCES).map(([type, r]) => ({
                    type: type as CapabilityStatementRestResource['type'],
                    interaction: [{ code: 'read' as const }, { code: 'search-type' as const }],
                    searchParam: r.params.map((name) => ({ name, type: PARAM_TYPES[name] ?? ('token' as const) })),
                })),
            },
        ],
    };
}

// Failed token requests per address: a misconfigured client retries; an
// attacker guessing gets nowhere fast. Per process.
const failures = new Map<string, number[]>();
const recent = (ip: string) => (failures.get(ip) ?? []).filter((t) => Date.now() - t < 60_000);

const fhirActor = (owner: Owner) => ({ id: `fhir:${owner.client.clientId}`, name: owner.client.name, role: 'fhir' });

export function fhirRouter() {
    const router = Router();
    const form = express.text({ type: 'application/x-www-form-urlencoded', limit: '64kb' });

    router.use(async (_req, _res, next) => {
        try {
            await connectDb();
            next();
        } catch (err) {
            next(err);
        }
    });

    router.get('/metadata', (_req, res) => send(res, 200, capabilityStatement()));

    router.get('/.well-known/smart-configuration', (_req, res) => {
        res.set('Cache-Control', 'no-store').json({
            token_endpoint: tokenUrl(),
            token_endpoint_auth_methods_supported: ['private_key_jwt'],
            token_endpoint_auth_signing_alg_values_supported: ['RS384', 'ES384'],
            grant_types_supported: ['client_credentials'],
            scopes_supported: ['system/*.read', 'system/*.rs', ...FHIR_RESOURCES.flatMap((t) => [`system/${t}.read`, `system/${t}.rs`])],
            capabilities: ['client-confidential-asymmetric'],
        });
    });

    router.post('/auth/token', form, async (req, res, next) => {
        const ip = req.ip ?? 'unknown';
        res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
        if (recent(ip).length >= 20) return res.status(429).json({ error: 'invalid_request', error_description: 'Too many failed requests. Wait a minute.' });
        try {
            const body = new URLSearchParams(typeof req.body === 'string' ? req.body : '');
            if (body.get('grant_type') !== 'client_credentials') throw new OAuthError(400, 'unsupported_grant_type', 'grant_type must be client_credentials');
            if (body.get('client_assertion_type') !== 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer') throw new OAuthError(400, 'invalid_request', 'client_assertion_type must be urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
            const assertion = body.get('client_assertion') ?? '';
            if (!assertion || assertion.length > 16_000) throw new OAuthError(400, 'invalid_request', 'client_assertion is missing');
            const client = await verifyAssertion(assertion, tokenUrl());
            const { grants, scope } = grantScopes(body.get('scope') ?? '', client.resources ?? []);
            if (!grants.length) throw new OAuthError(400, 'invalid_scope', 'None of the scopes asked for is allowed for this client (such as system/Patient.read)');
            const accessToken = await issueToken(client, grants);
            await audit({ actor: { id: `fhir:${client.clientId}`, name: client.name, role: 'fhir' }, ip, action: 'fhir.token_issued', entity: 'fhir_client', entityId: client._id, details: { scope } });
            res.json({ access_token: accessToken, token_type: 'bearer', expires_in: TOKEN_SECONDS, scope });
        } catch (err) {
            if (!(err instanceof OAuthError)) return next(err);
            if (failures.size > 10_000) failures.clear();
            failures.set(ip, [...recent(ip), Date.now()]);
            logger.info({ ip, error: err.error }, 'FHIR token refused');
            res.status(err.status).json({ error: err.error, error_description: err.message });
        }
    });

    // Every resource needs a bearer token.
    router.use(async (req, res, next) => {
        try {
            const m = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '');
            const owner = m ? await tokenOwner(m[1]!) : null;
            if (!owner) {
                res.set('WWW-Authenticate', `Bearer realm="scopex"${m ? ', error="invalid_token"' : ''}`);
                return send(res, 401, outcome('login', m ? 'The access token is not valid or has expired' : 'An access token is needed (SMART Backend Services)'));
            }
            req.fhir = owner;
            next();
        } catch (err) {
            next(err);
        }
    });

    for (const [type, r] of Object.entries(RESOURCES)) {
        const allowed = (req: Request, op: 'r' | 's') => {
            if (!req.fhir!.grants.has(`${type}.${op}`)) throw new FhirError(403, 'forbidden', `This client may not ${op === 'r' ? 'read' : 'search'} ${type}`);
        };
        const search = async (req: Request, res: Response) => {
            allowed(req, 's');
            const s = readSearch(req, r.params);
            const { resources, next } = await r.search(s);
            await audit({ actor: fhirActor(req.fhir!), ip: req.ip, action: 'fhir.search', entity: 'fhir_client', entityId: req.fhir!.client._id, details: { resource: type, count: resources.length } });
            send(res, 200, searchset(type, s, resources, next));
        };
        router.get(`/${type}`, wrap(search));
        router.post(`/${type}/_search`, form, wrap(search));
        router.get(
            `/${type}/:id`,
            wrap(async (req, res) => {
                allowed(req, 'r');
                const resource = await r.read(String(req.params.id));
                await audit({ actor: fhirActor(req.fhir!), ip: req.ip, action: 'fhir.read', entity: 'fhir_client', entityId: req.fhir!.client._id, details: { resource: type, count: 1 } });
                send(res, 200, resource);
            }),
        );
    }

    router.use((req, res) => send(res, 404, outcome('not-supported', `${req.method} ${req.path.slice(0, 80)} is not offered`)));
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    router.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
        if (err instanceof FhirError) return send(res, err.status, outcome(err.code, err.message));
        logger.error({ err: err.message }, 'FHIR request failed');
        send(res, 500, outcome('exception', 'Something went wrong'));
    });
    return router;
}

const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
