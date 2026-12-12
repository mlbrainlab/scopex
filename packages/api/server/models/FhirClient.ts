import mongoose from 'mongoose';

const actor = { _id: false, id: String, name: String };

// A system that reads Scopex over FHIR (SMART Backend Services): it proves
// who it is with a JWT signed by its own private key. Scopex keeps only the
// public keys (a JWK set), never a secret.
const FhirClientSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        // What the client puts in iss and sub.
        clientId: { type: String, required: true, unique: true },
        // The JWK set, as JSON: public RSA (2048 bits or more) or P-384 keys.
        jwks: { type: String, required: true },
        // The resource types it may read and search.
        resources: [String],
        active: { type: Boolean, default: true },
        lastTokenAt: Date,
        createdBy: actor,
    },
    { timestamps: true, versionKey: false },
);

// An access token handed out: only its SHA-256 is kept. Gone when it expires.
const FhirTokenSchema = new mongoose.Schema(
    {
        hash: { type: String, required: true, unique: true },
        client: { type: mongoose.Schema.Types.ObjectId, ref: 'FhirClient', required: true },
        // "Patient.r", "Patient.s", …
        grants: [String],
        expiresAt: { type: Date, required: true, expires: 0 },
    },
    { versionKey: false },
);

// A client assertion's jti, kept past its expiry so it can't be used twice.
const FhirJtiSchema = new mongoose.Schema(
    {
        client: { type: mongoose.Schema.Types.ObjectId, required: true },
        jti: { type: String, required: true },
        createdAt: { type: Date, default: Date.now, expires: 900 },
    },
    { versionKey: false },
);
FhirJtiSchema.index({ client: 1, jti: 1 }, { unique: true });

// Defined once: tests and the dev server may import this module more than once.
const defineClient = () => mongoose.model('FhirClient', FhirClientSchema);
const defineToken = () => mongoose.model('FhirToken', FhirTokenSchema);
const defineJti = () => mongoose.model('FhirJti', FhirJtiSchema);
export const FhirToken = (mongoose.models.FhirToken as ReturnType<typeof defineToken>) ?? defineToken();
export const FhirJti = (mongoose.models.FhirJti as ReturnType<typeof defineJti>) ?? defineJti();
export default (mongoose.models.FhirClient as ReturnType<typeof defineClient>) ?? defineClient();
