import mongoose from 'mongoose';

const actor = { _id: false, id: String, name: String };

// A lab bridge: the service on the lab network that talks to analyzers and
// label printers. It pairs once with a one-time code an admin creates, then
// signs every request with its own key; only the public key is kept here.
const BridgeSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        // Ed25519, SPKI DER as base64. Empty until the bridge pairs.
        publicKey: { type: String, default: '' },
        // The pairing code's SHA-256 and when it stops working. Cleared once used.
        pairing: { _id: false, codeHash: String, expiresAt: Date },
        pairedAt: Date,
        hostname: { type: String, default: '' },
        version: { type: String, default: '' },
        lastSeenAt: Date,
        // Its SSH public key (OpenSSH), for EMR SFTP servers to let it in.
        sshKey: { type: String, default: '' },
        // The last heartbeat: the bridge's queue and each instrument's connection.
        status: {
            _id: false,
            // What it can do beyond analyzers, such as print.
            features: [String],
            pending: Number,
            oldestPendingAt: Date,
            instruments: [{ _id: false, id: String, state: String, detail: String, since: Date }],
        },
        revokedAt: Date,
        revokedBy: actor,
        createdBy: actor,
    },
    { timestamps: true, versionKey: false },
);
BridgeSchema.index({ 'pairing.codeHash': 1 }, { sparse: true });

// A nonce a bridge has used, kept long enough to refuse a replay of the same
// signed request (longer than the clock skew allowed).
const BridgeNonceSchema = new mongoose.Schema(
    {
        bridge: { type: mongoose.Schema.Types.ObjectId, required: true },
        nonce: { type: String, required: true },
        createdAt: { type: Date, default: Date.now, expires: 900 },
    },
    { versionKey: false },
);
BridgeNonceSchema.index({ bridge: 1, nonce: 1 }, { unique: true });

// Defined once: tests and the dev server may import this module more than once.
const defineBridge = () => mongoose.model('Bridge', BridgeSchema);
const defineNonce = () => mongoose.model('BridgeNonce', BridgeNonceSchema);
export const BridgeNonce = (mongoose.models.BridgeNonce as ReturnType<typeof defineNonce>) ?? defineNonce();
export default (mongoose.models.Bridge as ReturnType<typeof defineBridge>) ?? defineBridge();
